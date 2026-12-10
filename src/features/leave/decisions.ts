// Leave decisions (issue #105, slice C; architecture.md "Migrated: leave decisions"; defaults rows
// 35, 248, 249). Rules:
// - Who: `leave_decisions` (owner any branch, branch manager their branches) decides and reads the
//   needs-substitute list; HR reads the inbox and parts of their branches through `leave_requests`
//   and decides nothing; sales and accountants have neither; a teacher uses "My leave" (403 here).
//   A part the caller cannot read (another branch's, or an unknown id) is the same audited 403 (AC4).
// - AC1/AC3: the decision is one guarded UPDATE (version and `status = 'pending'`) in the caller's
//   transaction; the database stamps who and when, and writes the teacher's notice (with the note
//   readable by the teacher). A decision is final in the app (row 249).
// - AC2: "needs substitute" is derived by the database readers; nothing is stored on the session.
// - AC6: one `leave.decided` audit entry per decision, in the same transaction; never the note.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { z } from "zod";
import { coverWindow, leaveOverallStatus, partViewStatus } from "./rules";
import {
  LEAVE_DECISIONS,
  LEAVE_INBOX_FILTERS,
  LEAVE_NOTE_MAX,
  MAX_INBOX_PAGE,
  type LeaveDecision,
  type LeaveInboxItem,
  type LeavePartDetail,
  type LeavePartSession,
  type NeedsSubstituteItem,
} from "./types";

const idSchema = z.uuid();
const inboxSchema = z
  .object({
    filter: z.enum(LEAVE_INBOX_FILTERS),
    branchId: idSchema.optional(),
    before: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(MAX_INBOX_PAGE).optional(),
  })
  .strict();
const getSchema = z.object({ id: idSchema }).strict();
const decideSchema = z
  .object({
    id: idSchema,
    version: z.number().int().min(1),
    decision: z.enum(LEAVE_DECISIONS),
    note: z.string().max(LEAVE_NOTE_MAX * 4).nullable(),
  })
  .strict();
const coverSchema = z.object({ branchId: idSchema.optional(), from: z.string().max(40).optional(), to: z.string().max(40).optional() }).strict();

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** The audited 403 for a part the caller cannot read or decide (unknown id and another branch's look the same). */
function partForbidden(ctx: PermissionContext, action: "read" | "write", id: string, branchId: string | null = null) {
  return new ForbiddenError({
    ctx,
    action,
    resource: action === "write" ? "leave_decisions" : "leave_requests",
    branchId,
    reason: "branch",
    entity: { type: "leave_request_part", id },
  });
}

type PartRow = {
  id: string;
  leave_request_id: string;
  branch_id: string;
  branch_name: string | null;
  teacher_id: string;
  teacher_name: string | null;
  home_branch_id: string;
  starts_on: string;
  ends_on: string;
  starts_time: string | null;
  ends_time: string | null;
  reason: string | null;
  request_status: "active" | "withdrawn";
  status: "pending" | "approved" | "declined";
  note: string | null;
  decided_at: Date | string | null;
  decided_by_name: string | null;
  version: number;
  requested_at: Date | string;
  lesson_count: number;
  needs_count: number;
};

function toItem(ctx: PermissionContext, r: PartRow): LeaveInboxItem {
  const status = partViewStatus(r.request_status, r.status);
  return {
    partId: r.id,
    leaveRequestId: r.leave_request_id,
    branchId: r.branch_id,
    branchName: r.branch_name ?? "",
    teacherId: r.teacher_id,
    teacherName: r.teacher_name ?? "",
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    startsTime: r.starts_time,
    endsTime: r.ends_time,
    status,
    lessonCount: r.lesson_count,
    needsSubstituteCount: r.needs_count,
    requestedAt: iso(r.requested_at),
    decidedAt: r.decided_at ? iso(r.decided_at) : null,
    version: r.version,
    canDecide: status === "pending" && can(ctx, "write", "leave_decisions", r.branch_id),
  };
}

const PART_COLUMNS = sql`
  p.id::text, r.id::text as leave_request_id, p.branch_id::text, b.name as branch_name, r.teacher_id::text, t.full_name as teacher_name,
  r.home_branch_id::text, r.starts_on::text, r.ends_on::text, to_char(r.starts_time, 'HH24:MI') as starts_time, to_char(r.ends_time, 'HH24:MI') as ends_time,
  r.reason, r.status as request_status, p.status, p.note, p.decided_at, p.version, r.created_at as requested_at,
  c.lesson_count, c.needs_count`;
const PART_FROM = sql`
  from leave_request_part p
  join leave_request r on r.id = p.leave_request_id
  left join teacher t on t.id = r.teacher_id
  left join branch b on b.id = p.branch_id
 cross join lateral (select count(*)::int as lesson_count, (count(*) filter (where s.needs_substitute))::int as needs_count
                       from app_leave_part_sessions(p.id) s) c`;

// ---------------------------------------------------------------------------------------------
// Inbox (AC1, AC4)
// ---------------------------------------------------------------------------------------------

/**
 * The inbox: pending parts (of active requests) first-day order, or the decided ones, newest first.
 * ONE statement under the caller's row-level security (a manager sees their branches' parts, HR
 * theirs too but cannot decide). A teacher is refused (they use "My leave").
 */
export async function listLeaveInbox(
  tx: Tx,
  ctx: PermissionContext,
  raw: { filter: "pending" | "decided"; branchId?: string; before?: string; limit?: number },
): Promise<Result<{ items: LeaveInboxItem[]; nextBefore: string | null }>> {
  const parsed = inboxSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { filter, branchId, before } = parsed.data;
  authorize(ctx, "read", "leave_requests", branchId ?? null);
  const limit = parsed.data.limit ?? MAX_INBOX_PAGE;
  const pending = filter === "pending";
  let cursor = sql``;
  if (before) {
    const [key, id] = before.split("|");
    const keyOk = pending ? /^\d{4}-\d{2}-\d{2}$/.test(key ?? "") : DATE_TIME.test(key ?? "");
    if (!key || !id || !keyOk || !idSchema.safeParse(id).success) return fail("validation.invalid");
    cursor = pending
      ? sql`and (r.starts_on, p.id) > (${key}::date, ${id}::uuid)`
      : sql`and (coalesce(p.decided_at, r.withdrawn_at, r.created_at), p.id) < (${key}::timestamptz, ${id}::uuid)`;
  }
  // The page is chosen first (limit + 1 rows) and only its parts are counted: app_leave_part_sessions
  // is not inlined, so counting before the limit would run it for every decided part ever.
  const rows = (await tx.execute(sql`
    with pg as materialized (
      select p.id, coalesce(p.decided_at, r.withdrawn_at, r.created_at) as sort_ts
        from leave_request_part p
        join leave_request r on r.id = p.leave_request_id
       where ${pending ? sql`p.status = 'pending' and r.status = 'active'` : sql`not (p.status = 'pending' and r.status = 'active')`}
         ${branchId ? sql`and p.branch_id = ${branchId}::uuid` : sql``} ${cursor}
       order by ${pending ? sql`r.starts_on, p.id` : sql`sort_ts desc, p.id desc`}
       limit ${limit + 1})
    select ${PART_COLUMNS},
           to_char(pg.sort_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as sort_at
      from pg
      join leave_request_part p on p.id = pg.id
      join leave_request r on r.id = p.leave_request_id
      left join teacher t on t.id = r.teacher_id
      left join branch b on b.id = p.branch_id
     cross join lateral (select count(*)::int as lesson_count, (count(*) filter (where s.needs_substitute))::int as needs_count
                           from app_leave_part_sessions(pg.id) s) c
     order by ${pending ? sql`r.starts_on, p.id` : sql`pg.sort_ts desc, p.id desc`}`)) as unknown as (PartRow & { sort_at: string })[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextBefore = rows.length > limit && last ? `${pending ? last.starts_on : last.sort_at}|${last.id}` : null;
  return ok({ items: page.map((r) => toItem(ctx, r)), nextBefore });
}

// ---------------------------------------------------------------------------------------------
// One part (AC1, AC4, AC5)
// ---------------------------------------------------------------------------------------------

type SessionRow = {
  class_session_id: string;
  starts_at: Date | string;
  ends_at: Date | string;
  status: LeavePartSession["status"];
  substitute_teacher_id: string | null;
  substitute_name: string | null;
  needs_substitute: boolean;
  class_id: string;
  class_code: string;
  class_name: string;
};

/** The part, its request, teacher and branch under the caller's policies; none: the audited 403. */
async function readPart(tx: Tx, ctx: PermissionContext, action: "read" | "write", id: string): Promise<PartRow> {
  const [row] = (await tx.execute(sql`
    select ${PART_COLUMNS}, d.full_name as decided_by_name
      ${PART_FROM}
      left join app_user d on d.id = p.decided_by
     where p.id = ${id}::uuid`)) as unknown as PartRow[];
  if (!row) throw partForbidden(ctx, action, id);
  return row;
}

/** One part with the branch's affected sessions (covered ones show the substitute). Reading is not audited (as in #104). */
export async function getLeavePart(tx: Tx, ctx: PermissionContext, raw: { id: string }): Promise<Result<LeavePartDetail>> {
  const parsed = getSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  authorize(ctx, "read", "leave_requests", null);
  const row = await readPart(tx, ctx, "read", parsed.data.id);
  const sessions = (await tx.execute(sql`
    select s.class_session_id::text, s.starts_at, s.ends_at, s.status, s.substitute_teacher_id::text, st.full_name as substitute_name,
           s.needs_substitute, c.id::text as class_id, c.code as class_code, c.name as class_name
      from app_leave_part_sessions(${row.id}::uuid) s
      join class_session cs on cs.id = s.class_session_id
      join class c on c.id = cs.class_id
      left join teacher st on st.id = s.substitute_teacher_id
     order by s.starts_at, s.class_session_id`)) as unknown as SessionRow[];
  // The overall status needs every part: the owner and HR of the home branch read them all; a manager
  // (and HR of another branch) sees their own part's status only (defaults row 35).
  let overall: LeavePartDetail["overall"] = null;
  if (ctx.role === "owner" || (ctx.role === "hr" && ctx.branchIds.includes(row.home_branch_id))) {
    const parts = (await tx.execute(sql`select status from app_leave_request_parts(${row.leave_request_id}::uuid)`)) as unknown as { status: "pending" | "approved" | "declined" }[];
    overall = leaveOverallStatus(row.request_status, parts.map((p) => p.status));
  }
  return ok({
    ...toItem(ctx, row),
    reason: row.reason,
    note: row.note,
    decidedByName: row.decided_by_name,
    overall,
    sessions: sessions.map((s) => ({
      classSessionId: s.class_session_id,
      startsAt: iso(s.starts_at),
      endsAt: iso(s.ends_at),
      classId: s.class_id,
      classCode: s.class_code,
      className: s.class_name,
      status: s.status,
      substituteTeacherId: s.substitute_teacher_id,
      substituteName: s.substitute_name,
      needsSubstitute: s.needs_substitute,
    })),
  });
}

// ---------------------------------------------------------------------------------------------
// Decide (AC1, AC2, AC3, AC6)
// ---------------------------------------------------------------------------------------------

/**
 * Approves or declines the part, once. Order: parse, role check (HR, sales, accountants and teachers
 * are refused before any query), read the part (none: the audited 403), the branch check, the
 * withdrawn / already decided / stale refusals, then the guarded UPDATE and the audit entry. The
 * database writes the teacher's notice and, for an approval, the busy slot.
 */
export async function decideLeavePart(
  deps: { tx: Tx; request?: AuditRequest; now?: () => Date },
  ctx: PermissionContext,
  raw: { id: string; version: number; decision: LeaveDecision; note: string | null },
): Promise<Result<{ version: number; status: LeaveDecision; needsSubstituteCount: number }>> {
  const { tx } = deps;
  const parsed = decideSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { id, version, decision } = parsed.data;
  const note = parsed.data.note === null ? null : parsed.data.note.trim() || null;
  if (note !== null && note.length > LEAVE_NOTE_MAX) return fail("validation.invalid", { fields: { note: "validation.invalid" } });
  authorize(ctx, "write", "leave_decisions", null);
  const part = await readPart(tx, ctx, "write", id);
  authorize(ctx, "write", "leave_decisions", part.branch_id, { entity: { type: "leave_request_part", id } });
  if (part.request_status !== "active") return fail("leave.not_active");
  if (part.status !== "pending") return fail("leave.already_decided");
  if (part.version !== version) return fail("leave.stale");
  const lessonCount = part.lesson_count;

  let updated: { version: number }[];
  try {
    updated = await tx.transaction(
      async (sp) =>
        (await sp.execute(sql`
          update leave_request_part
             set status = ${decision}, note = ${note}, version = version + 1
           where id = ${id}::uuid and version = ${version} and status = 'pending'
          returning version`)) as unknown as { version: number }[],
    );
  } catch (e) {
    const { code, constraint_name: constraint } = pgError(e);
    if (code === "23514" && constraint === "leave_request_part_withdrawn") return fail("leave.not_active");
    throw e;
  }
  if (updated.length === 0) {
    const [again] = (await tx.execute(sql`select status, version from leave_request_part where id = ${id}::uuid`)) as unknown as { status: string; version: number }[];
    return fail(again && again.status !== "pending" ? "leave.already_decided" : "leave.stale");
  }
  await writeAudit(tx, {
    action: "leave.decided",
    entityType: "leave_request_part",
    entityId: id,
    branchId: part.branch_id,
    metadata: {
      teacherId: part.teacher_id,
      leaveRequestId: part.leave_request_id,
      decision,
      startsOn: part.starts_on,
      endsOn: part.ends_on,
      lessonCount,
      explained: note !== null,
    },
    request: deps.request,
  });
  let needsSubstituteCount = 0;
  if (decision === "approved") {
    const [n] = (await tx.execute(sql`select (count(*) filter (where needs_substitute))::int as n from app_leave_part_sessions(${id}::uuid)`)) as unknown as { n: number }[];
    needsSubstituteCount = n?.n ?? 0;
  }
  return ok({ version: updated[0].version, status: decision, needsSubstituteCount });
}

// ---------------------------------------------------------------------------------------------
// Needs-substitute list (AC2)
// ---------------------------------------------------------------------------------------------

type CoverRow = {
  class_session_id: string;
  starts_at: Date | string;
  ends_at: Date | string;
  branch_id: string;
  branch_name: string | null;
  class_id: string;
  class_code: string;
  class_name: string;
  teacher_id: string;
  teacher_name: string | null;
  leave_request_part_id: string;
  leave_request_id: string;
};

/** The sessions of the caller's branches (or one) in the window that need a substitute now, by start. */
export async function listNeedsSubstitute(
  tx: Tx,
  ctx: PermissionContext,
  raw: { branchId?: string; from?: string; to?: string },
  now?: () => Date,
): Promise<Result<{ items: NeedsSubstituteItem[] }>> {
  const parsed = coverSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  authorize(ctx, "read", "leave_decisions", parsed.data.branchId ?? null);
  const window = coverWindow(parsed.data, now?.() ?? new Date());
  if (!window) return fail("validation.invalid");
  const branches = parsed.data.branchId ? [parsed.data.branchId] : [...ctx.branchIds];
  if (branches.length === 0) return ok({ items: [] });
  const rows = (await tx.execute(sql`
    select n.class_session_id::text, n.starts_at, n.ends_at, n.branch_id::text, b.name as branch_name, c.id::text as class_id, c.code as class_code,
           c.name as class_name, n.teacher_id::text, t.full_name as teacher_name, n.leave_request_part_id::text, n.leave_request_id::text
      from app_leave_needs_substitute(${`{${branches.join(",")}}`}::uuid[], ${window.from.toISOString()}::timestamptz, ${window.to.toISOString()}::timestamptz) n
      join class_session cs on cs.id = n.class_session_id
      join class c on c.id = cs.class_id
      left join teacher t on t.id = n.teacher_id
      left join branch b on b.id = n.branch_id
     order by n.starts_at, n.class_session_id`)) as unknown as CoverRow[];
  return ok({
    items: rows.map((r) => ({
      classSessionId: r.class_session_id,
      startsAt: iso(r.starts_at),
      endsAt: iso(r.ends_at),
      branchId: r.branch_id,
      branchName: r.branch_name ?? "",
      classId: r.class_id,
      classCode: r.class_code,
      className: r.class_name,
      teacherId: r.teacher_id,
      teacherName: r.teacher_name ?? "",
      leaveRequestPartId: r.leave_request_part_id,
      leaveRequestId: r.leave_request_id,
    })),
  });
}
