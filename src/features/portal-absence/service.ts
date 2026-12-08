// Portal absence form (issue #97): a parent reports that a child will miss class (a student
// with portal access reports for themselves, AC5). Runs in the portal request's
// withTenant(anonymousContext(tenantId)) transaction with the signed-in portal account id
// (ADR 0010), only through the definers of migration 0037 (architecture.md "Migrated: portal
// absence form and cancellable absent notices"): app_portal_absence_sessions for the preview
// (AC2) and app_portal_record_absence for the report and its confirmation message(s) (AC3).
// Portal code never reads the schedule or absence tables directly. Both functions answer for the
// account's eligible students only; the child is checked against app_portal_children first, so
// another family's child is not_found (404) and never "no sessions".
//
// On a new report this writes `absence.recorded` (actor anonymous, never the reason) and sends
// one `message.deliver` job per confirmation on the same transaction (ADR 0011 §3b); without
// the job the worker's sweeper still delivers it within a minute. A repeated submit
// (already_recorded) shows the same success and writes nothing.
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { tenantSetting, type Tx } from "@/db";
import { toLocal } from "@/features/classes/plan";
import { portalChildren, portalTimeZone } from "@/features/portal-timetable/service";
import { selectChild, showChildSwitcher, type PortalChild } from "@/features/portal-timetable/selection";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { appJobSender, type JobSender } from "@/lib/messaging/queue/jobs";
import { deliverPayload } from "@/lib/messaging/queue/queues";
import { fieldErrors } from "@/features/students/schemas";
import {
  composeReason,
  horizonError,
  PORTAL_MAX_DAYS_AHEAD_SETTING,
  readPortalMaxDaysAhead,
  mapOutcome,
  previewAbsenceSchema,
  previewRefusal,
  rangeError,
  submitAbsenceSchema,
  type ReasonText,
  type Refusal,
} from "./schema";

type Account = { tenantId: string; portalAccountId: string; kind: "guardian" | "student" };

export type PortalAbsenceSession = {
  id: string;
  className: string;
  /** `yyyy-mm-dd`, the center's day. */
  date: string;
  /** ISO weekday of `date`: 1 = Thứ Hai … 7 = Chủ nhật. */
  weekday: number;
  /** `HH:mm`, the center's time. */
  startTime: string;
  endTime: string;
  /** The teacher already took the child's attendance (AC4). */
  attendanceTaken: boolean;
  /** The session has already begun (defaults row 97). */
  started: boolean;
};

export type PortalAbsencePreview = {
  fromDate: string;
  toDate: string;
  sessions: PortalAbsenceSession[];
  /** Set when the report would be refused: the form asks the parent to contact the center. */
  refusal: Refusal | null;
};

export type PortalAbsenceSubmitted =
  | { kind: "recorded"; fromDate: string; toDate: string; lessonCount: number }
  | { kind: "refused"; refusal: Refusal };

export type PortalAbsenceForm =
  | { status: "not_found" }
  | {
      status: "ok";
      kind: "guardian" | "student";
      children: PortalChild[];
      showSwitcher: boolean;
      /** Null when the account sees no student right now. */
      child: PortalChild | null;
      /** The center's today (`yyyy-mm-dd`): the earliest day the form accepts. */
      today: string;
    };

type SessionRow = {
  class_session_id: string;
  class_name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  session_day: string;
  attendance_taken: boolean;
  started: boolean;
};

type RecordRow = {
  outcome: string;
  absence_report_id: string | null;
  branch_id: string | null;
  class_session_ids: string[] | null;
  message_ids: string[] | null;
};

const invalid = (fields: Record<string, string>) => fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

const sqlStateOf = (e: unknown): string | undefined => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err.cause?.code ?? err.code;
};

/** Runs `fn` in a savepoint; 22023 (the definers' refusal of a range or reason) answers null. */
async function refusingInvalid<T>(tx: Tx, fn: (sp: Tx) => Promise<T>): Promise<T | null> {
  try {
    return await tx.transaction(fn);
  } catch (e) {
    if (sqlStateOf(e) === "22023") return null;
    throw e;
  }
}

/** The page: the account's children with the selected one (`?child=`, 404 when not theirs), and today. */
export async function loadPortalAbsenceForm(tx: Tx, account: Account, requested: string | string[] | undefined, now = new Date()): Promise<PortalAbsenceForm> {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  const today = todayIn(await portalTimeZone(tx), now);
  return {
    status: "ok",
    kind: account.kind,
    children,
    showSwitcher: showChildSwitcher(account.kind, children),
    child: selection.status === "ok" ? selection.child : null,
    today,
  };
}

/** absence.portal_max_days_ahead of the request's center (defaults row 98). */
async function maxDaysAhead(tx: Tx, tenantId: string): Promise<number> {
  const [row] = await tx
    .select({ value: tenantSetting.value })
    .from(tenantSetting)
    .where(and(eq(tenantSetting.tenantId, tenantId), eq(tenantSetting.key, PORTAL_MAX_DAYS_AHEAD_SETTING)));
  return readPortalMaxDaysAhead(row?.value);
}

/** True when the student is one the account may see now (app_portal_children). */
async function isChild(tx: Tx, account: Account, studentId: string): Promise<boolean> {
  const children = await portalChildren(tx, account.portalAccountId);
  return children.some((c) => c.studentId.toLowerCase() === studentId.toLowerCase());
}

/** AC2, AC4: the sessions a report for these dates would cover, and whether it would be refused. */
export async function previewPortalAbsence(tx: Tx, account: Account, raw: unknown, now = new Date()): Promise<Result<PortalAbsencePreview>> {
  const parsed = previewAbsenceSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const bad = rangeError(input);
  if (bad) return invalid(bad);
  const far = horizonError(input.fromDate, todayIn(await portalTimeZone(tx), now), await maxDaysAhead(tx, account.tenantId));
  if (far) return invalid(far);
  // No rows also means "no sessions": another family's child must be a 404, not an empty list.
  if (!(await isChild(tx, account, input.studentId))) return fail("not_found");

  const rows = await refusingInvalid(
    tx,
    async (sp) =>
      (await sp.execute(
        sql`select class_session_id, class_name, starts_at, ends_at, session_day::text as session_day, attendance_taken, started
              from app_portal_absence_sessions(${account.portalAccountId}::uuid, ${input.studentId}::uuid, ${input.fromDate}::date, ${input.toDate}::date)`,
      )) as unknown as SessionRow[],
  );
  if (rows === null) return invalid({ toDate: "absences.invalid_range" });

  const timeZone = await portalTimeZone(tx);
  const sessions = rows.map((r): PortalAbsenceSession => {
    const start = toLocal(new Date(r.starts_at), timeZone);
    const end = toLocal(new Date(r.ends_at), timeZone);
    return {
      id: r.class_session_id,
      className: r.class_name,
      date: r.session_day,
      weekday: start.weekday,
      startTime: start.time,
      endTime: end.time,
      attendanceTaken: r.attendance_taken,
      started: r.started,
    };
  });
  return ok({ fromDate: input.fromDate, toDate: input.toDate, sessions, refusal: previewRefusal(input, todayIn(timeZone, now), sessions) });
}

export type SubmitDeps = {
  /** The Vietnamese labels the stored reason is written with (messages/vi.json). */
  reasonText: ReasonText;
  request?: AuditRequest;
  /** Default: the web app's pg-boss sender. */
  jobs?: JobSender;
};

/**
 * AC3, AC4: records the report through app_portal_record_absence and, when it is new, audits it
 * and sends its confirmation job(s). A refusal (past day, marked or started session) is a result
 * for the form, not an error.
 */
export async function submitPortalAbsence(tx: Tx, account: Account, raw: unknown, deps: SubmitDeps, now = new Date()): Promise<Result<PortalAbsenceSubmitted>> {
  const parsed = submitAbsenceSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const bad = rangeError(input);
  if (bad) return invalid(bad);
  const far = horizonError(input.fromDate, todayIn(await portalTimeZone(tx), now), await maxDaysAhead(tx, account.tenantId));
  if (far) return invalid(far);
  const reason = composeReason(input.reasonChoice, input.reasonNote, deps.reasonText);

  const rows = await refusingInvalid(
    tx,
    async (sp) =>
      (await sp.execute(
        sql`select outcome, absence_report_id, branch_id, class_session_ids, message_ids
              from app_portal_record_absence(${account.portalAccountId}::uuid, ${input.studentId}::uuid,
                                             ${input.fromDate}::date, ${input.toDate}::date, ${reason})`,
      )) as unknown as RecordRow[],
  );
  if (rows === null) return invalid({ reasonNote: "validation.invalid" });
  const row = rows[0];
  if (!row) throw new Error("app_portal_record_absence returned no row");

  const view = mapOutcome(row.outcome);
  const lessonCount = row.class_session_ids?.length ?? 0;
  switch (view.kind) {
    case "not_found":
      return fail("not_found");
    case "invalid_range":
      return invalid({ toDate: "absences.invalid_range" });
    case "refused":
      return ok({ kind: "refused", refusal: view.refusal });
    case "already_recorded":
      return ok({ kind: "recorded", fromDate: input.fromDate, toDate: input.toDate, lessonCount });
    case "recorded": {
      const reportId = row.absence_report_id!;
      await writeAudit(tx, {
        action: "absence.recorded",
        entityType: "absence_report",
        entityId: reportId,
        branchId: row.branch_id,
        actor: { type: "anonymous" },
        metadata: {
          studentId: input.studentId,
          fromDate: input.fromDate,
          toDate: input.toDate,
          mergedCount: 0,
          mergedIds: [],
          lessonCount,
          source: "portal",
          portalAccountId: account.portalAccountId,
        },
        request: deps.request,
      });
      const jobs = deps.jobs ?? appJobSender();
      for (const id of row.message_ids ?? []) await jobs.sendDeliver(tx, deliverPayload(account.tenantId, id));
      return ok({ kind: "recorded", fromDate: input.fromDate, toDate: input.toDate, lessonCount });
    }
  }
}
