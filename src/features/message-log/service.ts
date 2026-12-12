// Message log (issue #131, slice B). Contract: architecture.md §4 "Migrated: message log and the
// retry by hand", ADR 0011 §3e. Rules:
// - Who (permission map `message_log`, roles.md): the owner (all branches) and branch managers (their
//   branches) read the log and retry a failed message once. Accountants, HR, sales and teachers: 403
//   (audited by the entry point) before any query. Row security (message_select) repeats it.
// - Everything runs as the caller (no definer). A message of another branch or center is not found.
// - The list never selects the text of a message; only getMessage does, and writes `message.viewed`
//   in the same transaction (texts carry minors' data).
// - The recipient is shown as a masked number only (`recipient_phone_masked`).
// - The retry is one UPDATE guarded by the database (message_update, message_guard); a plain SELECT
//   gives the refusal reason first (a locking read would hide a sent row behind message_update's USING).
import "server-only";
import { sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import type { GuardianRelationship, MessageApprovalDecision, MessageError, MessageRetryableError, MessageStatus, MessageType } from "@/db/schema";
import { addDays } from "@/features/message-log/params";
import { localMidnightUtc } from "@/features/commission/form";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { auditPageView, writeAudit, type PageViewRequest } from "@/lib/audit";
import { formatDateTime } from "@/lib/format/date";
import { appJobSender, type JobSender } from "@/lib/messaging/queue/jobs";
import { deliverPayload } from "@/lib/messaging/queue/queues";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import {
  MESSAGE_LOG_PAGE_SIZE,
  STUDENT_MESSAGES_PAGE_SIZE,
  type MessageDetail,
  type MessageLogChannel,
  type MessageLogCursor,
  type MessageLogFilters,
  type MessageLogPage,
  type MessageLogRow,
  type MessageRelated,
  type MessageViewSource,
  type RetryResult,
  type StudentMessagesPage,
} from "./types";

/**
 * `tx` runs the call in a caller-owned transaction (tests that roll back, a page that loads
 * several things at once); without it the service opens its own `withTenant` transaction.
 */
export type MessageLogDeps = { tx?: Tx; request?: PageViewRequest };

const run = <T>(ctx: PermissionContext, deps: MessageLogDeps, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  deps.tx ? fn(deps.tx) : withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn);

const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);
const MICRO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

type RowDb = {
  id: string;
  created_at: string;
  created_at_key: string;
  sent_at: string | null;
  branch_id: string;
  branch_name: string;
  student_id: string;
  student_name: string;
  recipient_kind: "guardian" | "student";
  recipient_name: string;
  relationship: GuardianRelationship | null;
  recipient_phone_masked: string | null;
  message_type: MessageType;
  channel: MessageLogChannel | null;
  status: MessageStatus;
  last_error_code: MessageError | null;
  retry_error_code: MessageRetryableError | null;
  retried: boolean;
  approval_decision: MessageApprovalDecision | null;
  cost_vnd: string | number | null;
};

// Never `rendered_text`. Timestamps as ISO strings so no driver setting matters.
const ROW_COLUMNS = sql.raw(`
    m.id,
    to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
    to_char(m.created_at at time zone 'UTC', ${MICRO}) as created_at_key,
    to_char(m.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as sent_at,
    m.branch_id, b.name as branch_name, m.student_id, s.full_name as student_name,
    m.recipient_kind,
    case when m.recipient_kind = 'guardian' then g.full_name else s.full_name end as recipient_name,
    sg.relationship, m.recipient_phone_masked, m.message_type, m.channel, m.status,
    m.last_error_code, m.retry_error_code, (m.retried_at is not null) as retried, m.approval_decision, m.cost_vnd`);

const ROW_FROM = sql`
      from message m
      join branch b on b.tenant_id = m.tenant_id and b.id = m.branch_id
      join student s on s.tenant_id = m.tenant_id and s.id = m.student_id
      left join guardian g on g.tenant_id = m.tenant_id and g.id = m.guardian_id
      left join student_guardian sg on sg.tenant_id = m.tenant_id and sg.student_id = m.student_id and sg.guardian_id = m.guardian_id`;

const toDate = (v: string | Date) => (v instanceof Date ? v : new Date(v));

function toRow(r: RowDb): MessageLogRow {
  return {
    id: r.id,
    createdAt: toDate(r.created_at),
    sentAt: r.sent_at === null ? null : toDate(r.sent_at),
    branchId: r.branch_id,
    branchName: r.branch_name,
    studentId: r.student_id,
    studentName: r.student_name,
    recipientKind: r.recipient_kind,
    recipientName: r.recipient_name ?? "",
    relationship: r.relationship ?? null,
    recipientPhoneMasked: r.recipient_phone_masked,
    messageType: r.message_type,
    channel: r.channel,
    status: r.status,
    errorCode: r.last_error_code,
    retryErrorCode: r.retry_error_code,
    retried: r.retried === true,
    approvalDecision: r.approval_decision ?? null,
    costVnd: r.cost_vnd === null || r.cost_vnd === undefined ? null : Number(r.cost_vnd),
  };
}

function filterSql(ctx: PermissionContext, f: MessageLogFilters, bounds: { from: string; toExclusive: string } | null) {
  const parts = [sql`m.tenant_id = ${ctx.tenantId}::uuid`];
  if (bounds) {
    parts.push(sql`m.created_at >= ${bounds.from}::timestamptz`, sql`m.created_at < ${bounds.toExclusive}::timestamptz`);
  }
  if (f.branchId) parts.push(sql`m.branch_id = ${f.branchId}::uuid`);
  if (f.types.length > 0) parts.push(sql`m.message_type in (${list(f.types)})`);
  parts.push(f.statuses.length > 0 ? sql`m.status in (${list(f.statuses)})` : sql`m.status <> 'forwarded'`);
  if (f.studentId) parts.push(sql`m.student_id = ${f.studentId}::uuid`);
  return sql.join(parts, sql` and `);
}

async function page(
  tx: Tx,
  where: ReturnType<typeof filterSql>,
  cursor: MessageLogCursor | null,
  limit: number,
): Promise<{ rows: MessageLogRow[]; nextCursor: MessageLogCursor | null }> {
  const after = cursor ? sql` and (m.created_at, m.id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : sql``;
  const found = (await tx.execute(sql`
    select ${ROW_COLUMNS}${ROW_FROM}
     where ${where}${after}
     order by m.created_at desc nulls last, m.id desc nulls last
     limit ${limit + 1}`)) as unknown as RowDb[];
  const shown = found.slice(0, limit);
  const last = shown[shown.length - 1];
  return {
    rows: shown.map(toRow),
    nextCursor: found.length > limit && last ? { createdAt: last.created_at_key, id: last.id } : null,
  };
}

/**
 * The log (AC1, AC2): messages in the local-day range with the filters, newest first, and the
 * totals (count and cost) over the same filters across every page. A `branchId` outside the
 * caller's branches is a 403, never an empty page.
 */
export async function listMessages(
  ctx: PermissionContext,
  filters: MessageLogFilters,
  cursor: MessageLogCursor | null,
  limit: number = MESSAGE_LOG_PAGE_SIZE,
  deps: MessageLogDeps = {},
): Promise<MessageLogPage> {
  authorize(ctx, "read", "message_log", filters.branchId);
  return run(ctx, deps, async (tx) => {
    const tz = await tenantTimeZone(tx, ctx.tenantId);
    const bounds = {
      from: localMidnightUtc(filters.from, tz).toISOString(),
      toExclusive: localMidnightUtc(addDays(filters.to, 1), tz).toISOString(),
    };
    const where = filterSql(ctx, filters, bounds);
    const [{ rows, nextCursor }, totals] = await Promise.all([
      page(tx, where, cursor, limit),
      tx.execute(sql`
        select count(*)::int as count, coalesce(sum(m.cost_vnd), 0)::bigint as cost_vnd
          from message m where ${where}`) as unknown as Promise<{ count: number; cost_vnd: string | number }[]>,
    ]);
    return { rows, nextCursor, totals: { count: Number(totals[0]?.count ?? 0), costVnd: Number(totals[0]?.cost_vnd ?? 0) } };
  });
}

/** One student's messages for the profile's Messages section: every status but `forwarded`, no date filter. */
export async function listStudentMessages(
  ctx: PermissionContext,
  studentId: string,
  cursor: MessageLogCursor | null,
  limit: number = STUDENT_MESSAGES_PAGE_SIZE,
  deps: MessageLogDeps = {},
): Promise<StudentMessagesPage> {
  authorize(ctx, "read", "message_log");
  return run(ctx, deps, (tx) =>
    page(
      tx,
      sql`m.tenant_id = ${ctx.tenantId}::uuid and m.student_id = ${studentId}::uuid and m.status <> 'forwarded'`,
      cursor,
      limit,
    ),
  );
}

type DetailDb = RowDb & {
  rendered_text: string | null;
  attempts: number;
  last_attempt_at: string | null;
  send_after: string;
  requested_by_name: string | null;
  retried_at: string | null;
  retried_by_name: string | null;
  approval_decided_at: string | null;
  approval_decided_by_name: string | null;
  related_type: MessageRelated["type"];
  related_id: string;
};

/**
 * One message with its text and related record (AC3), or null when the caller cannot see it
 * (unknown id, another branch or center: 404, nothing written). Writes `message.viewed` in the same
 * transaction.
 */
export async function getMessage(
  ctx: PermissionContext,
  id: string,
  source: MessageViewSource,
  deps: MessageLogDeps = {},
): Promise<MessageDetail | null> {
  authorize(ctx, "read", "message_log");
  return run(ctx, deps, async (tx) => {
    const found = (await tx.execute(sql`
      select ${ROW_COLUMNS},
             m.rendered_text, m.attempts, m.related_type, m.related_id,
             to_char(m.last_attempt_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_attempt_at,
             to_char(m.send_after at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as send_after,
             to_char(m.retried_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as retried_at,
             to_char(m.approval_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as approval_decided_at,
             ru.full_name as requested_by_name, tu.full_name as retried_by_name, du.full_name as approval_decided_by_name
        ${ROW_FROM}
        left join app_user ru on ru.tenant_id = m.tenant_id and ru.id = m.requested_by
        left join app_user tu on tu.tenant_id = m.tenant_id and tu.id = m.retried_by
        left join app_user du on du.tenant_id = m.tenant_id and du.id = m.approval_decided_by
       where m.tenant_id = ${ctx.tenantId}::uuid and m.id = ${id}::uuid`)) as unknown as DetailDb[];
    const r = found[0];
    if (!r) return null;
    authorize(ctx, "read", "message_log", r.branch_id);
    const tz = await tenantTimeZone(tx, ctx.tenantId);
    const related = await resolveRelated(tx, ctx, r, tz);
    await auditPageView(tx, deps.request, {
      action: "message.viewed",
      entityType: "message",
      entityId: id,
      branchId: r.branch_id,
      metadata: { source },
    });
    const base = toRow(r);
    return {
      ...base,
      renderedText: r.rendered_text,
      attempts: Number(r.attempts),
      lastAttemptAt: r.last_attempt_at === null ? null : toDate(r.last_attempt_at),
      sendAfter: toDate(r.send_after),
      requestedByName: r.requested_by_name,
      retriedAt: r.retried_at === null ? null : toDate(r.retried_at),
      retriedByName: r.retried_by_name,
      approvalDecidedByName: r.approval_decided_by_name,
      approvalDecidedAt: r.approval_decided_at === null ? null : toDate(r.approval_decided_at),
      related,
      canRetry:
        r.status === "failed" &&
        r.retried_at === null &&
        r.last_error_code !== "send_unknown" &&
        can(ctx, "write", "message_log", r.branch_id),
      canDecide: r.status === "waiting_approval" && can(ctx, "write", "message_approval", r.branch_id),
    };
  });
}

type RelatedDb = { class_id: string | null; session_id: string | null; starts_at: string | null; name: string | null; student_id: string | null };

/** The related record as the caller reads it; a record that is gone or unreadable has no label or link. */
async function resolveRelated(tx: Tx, ctx: PermissionContext, m: DetailDb, tz: string): Promise<MessageRelated> {
  const gone = { type: m.related_type, id: m.related_id, label: null, href: null } satisfies MessageRelated;
  const at = (iso: string | null) => (iso ? formatDateTime(new Date(iso), tz) : "");
  const stamp = `to_char(cs.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const one = async (query: ReturnType<typeof sql>) => ((await tx.execute(query)) as unknown as RelatedDb[])[0];
  const rid = m.related_id;
  const tenant = ctx.tenantId;

  switch (m.related_type) {
    case "class_session":
    case "exercise":
    case "lesson_report": {
      const row =
        m.related_type === "class_session"
          ? await one(sql`select cs.class_id, cs.id as session_id, ${sql.raw(stamp)} as starts_at, c.name
              from class_session cs join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
             where cs.tenant_id = ${tenant}::uuid and cs.id = ${rid}::uuid`)
          : m.related_type === "exercise"
            ? await one(sql`select cs.class_id, cs.id as session_id, ${sql.raw(stamp)} as starts_at, c.name
                from exercise x join class_session cs on cs.tenant_id = x.tenant_id and cs.id = x.class_session_id
                join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
               where x.tenant_id = ${tenant}::uuid and x.id = ${rid}::uuid`)
            : await one(sql`select cs.class_id, cs.id as session_id, ${sql.raw(stamp)} as starts_at, c.name
                from lesson_report lr join class_session cs on cs.tenant_id = lr.tenant_id and cs.id = lr.class_session_id
                join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
               where lr.tenant_id = ${tenant}::uuid and lr.id = ${rid}::uuid`);
      if (!row?.class_id || !row.session_id) return gone;
      const base = `/staff/classes/${row.class_id}/sessions/${row.session_id}`;
      return {
        type: m.related_type,
        id: rid,
        label: `${row.name} · ${at(row.starts_at)}`,
        href: m.related_type === "lesson_report" ? `${base}/report` : base,
      };
    }
    case "enrolment": {
      const row = await one(sql`select co.name, e.student_id
          from enrolment e join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
         where e.tenant_id = ${tenant}::uuid and e.id = ${rid}::uuid`);
      if (!row?.student_id) return gone;
      return { type: "enrolment", id: rid, label: row.name, href: `/staff/students/${row.student_id}/enrolments/${rid}` };
    }
    case "absence_report": {
      const row = await one(sql`select a.student_id, s.full_name as name
          from absence_report a join student s on s.tenant_id = a.tenant_id and s.id = a.student_id
         where a.tenant_id = ${tenant}::uuid and a.id = ${rid}::uuid`);
      if (!row?.student_id) return gone;
      return { type: "absence_report", id: rid, label: row.name, href: `/staff/students/${row.student_id}/absences` };
    }
    case "schedule_notice": {
      // The notice has no page: its label is the time the changes were gathered (#139).
      const row = await one(sql`select to_char(sn.formed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at
          from schedule_notice sn where sn.tenant_id = ${tenant}::uuid and sn.id = ${rid}::uuid`);
      if (!row?.starts_at) return gone;
      return { type: "schedule_notice", id: rid, label: at(row.starts_at), href: null };
    }
    case "class_enrolment": {
      // The student's new place after a class change (#378): the new class, linked to its page.
      const row = await one(sql`select ce.class_id, c.name
          from class_enrolment ce join class c on c.tenant_id = ce.tenant_id and c.id = ce.class_id
         where ce.tenant_id = ${tenant}::uuid and ce.id = ${rid}::uuid`);
      if (!row?.class_id) return gone;
      return { type: "class_enrolment", id: rid, label: row.name, href: `/staff/classes/${row.class_id}` };
    }
    case "student": {
      const row = await one(sql`select s.id as student_id, s.full_name as name from student s
         where s.tenant_id = ${tenant}::uuid and s.id = ${rid}::uuid`);
      if (!row?.student_id) return gone;
      return { type: "student", id: rid, label: row.name, href: `/staff/students/${rid}` };
    }
  }
}

/**
 * Retries a failed message once (AC4): the same row goes back from `failed` to `queued`, the
 * delivery job is sent in the same transaction, and `message.retried` is written. A second call
 * (double click, concurrent retry) answers `already_retried` and writes nothing.
 */
export async function retryMessage(
  ctx: PermissionContext,
  id: string,
  jobs: JobSender = appJobSender(),
  deps: MessageLogDeps = {},
): Promise<RetryResult> {
  authorize(ctx, "write", "message_log");
  return run(ctx, deps, async (tx): Promise<RetryResult> => {
    // A plain SELECT, not FOR UPDATE: a locking read applies message_update's USING, so a row that
    // is not failed would look missing instead of refused.
    const found = (await tx.execute(
      sql`select status, last_error_code, retried_at, branch_id from message where id = ${id}::uuid and tenant_id = ${ctx.tenantId}::uuid`,
    )) as unknown as { status: MessageStatus; last_error_code: MessageError | null; retried_at: string | null; branch_id: string }[];
    const row = found[0];
    if (!row) return { ok: false, reason: "not_found" };
    authorize(ctx, "write", "message_log", row.branch_id);
    if (row.retried_at !== null) return { ok: false, reason: "already_retried" };
    if (row.status !== "failed") return { ok: false, reason: "not_failed" };
    if (row.last_error_code === "send_unknown") return { ok: false, reason: "send_unknown" };
    const updated = (await tx.execute(sql`
      update message set status = 'queued', send_after = now(), last_error_code = null,
             retried_at = now(), retried_by = app_current_user_id(), retry_error_code = last_error_code
       where id = ${id}::uuid and status = 'failed' and retried_at is null and last_error_code <> 'send_unknown'
       returning id`)) as unknown as { id: string }[];
    if (updated.length === 0) return { ok: false, reason: "already_retried" };
    await writeAudit(tx, {
      action: "message.retried",
      entityType: "message",
      entityId: id,
      branchId: row.branch_id,
      metadata: { errorCode: row.last_error_code },
      request: deps.request,
    });
    await jobs.sendDeliver(tx, deliverPayload(ctx.tenantId, id));
    return { ok: true };
  });
}
