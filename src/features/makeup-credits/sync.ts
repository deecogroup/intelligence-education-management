// The make-up credit calls of the attendance save and of the daily expiry, with their audit
// entries (issue #125, architecture.md §4 "Migrated: make-up credits from attendance"). No
// "server-only" marker: the message worker (src/jobs, run by tsx outside Next) shares this file.
// Audit metadata carries ids, dates and codes only; its keys avoid "session" and "note" (the
// sanitiser drops them): the missed lesson is `classId` + `missedOn`.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { MakeupCreditKind, MakeupWithheldReason } from "@/db/schema";
import { writeAudit, type AuditActor, type AuditRequest } from "@/lib/audit/write";

export type MakeupSyncOutcome = "created" | "existing" | "withheld" | "not_eligible" | "cancelled";

type SyncDbRow = {
  student_id: string;
  enrolment_id: string;
  attendance_id: string | null;
  credit_id: string | null;
  outcome: MakeupSyncOutcome;
  kind: MakeupCreditKind | null;
  valid_until: string | null;
  withheld_reason: MakeupWithheldReason | null;
};

export type MakeupSyncRow = {
  studentId: string;
  enrolmentId: string;
  attendanceId: string | null;
  creditId: string | null;
  outcome: MakeupSyncOutcome;
  kind: MakeupCreditKind | null;
  validUntil: string | null;
  withheldReason: MakeupWithheldReason | null;
};

/** The session the marks belong to; `missedOn` is its local date. */
export type MakeupSyncSession = { sessionId: string; classId: string; branchId: string; missedOn: string };

/**
 * Calls app_makeup_credit_sync_marks once for the students whose mark was inserted or whose
 * status changed, and writes one audit entry per outcome. Call it inside the save's savepoint,
 * after the writes and before the save's own audit entries. A database refusal propagates.
 */
export async function syncMakeupMarks(
  tx: Tx,
  session: MakeupSyncSession,
  studentIds: readonly string[],
  request?: AuditRequest,
): Promise<MakeupSyncRow[]> {
  if (studentIds.length === 0) return [];
  const ids = sql`array[${sql.join(studentIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  const raw = (await tx.execute(
    sql`select student_id, enrolment_id, attendance_id, credit_id, outcome, kind, valid_until::text as valid_until, withheld_reason
          from app_makeup_credit_sync_marks(${session.sessionId}::uuid, ${ids})`,
  )) as unknown as SyncDbRow[];
  const rows: MakeupSyncRow[] = raw.map((r) => ({
    studentId: r.student_id,
    enrolmentId: r.enrolment_id,
    attendanceId: r.attendance_id,
    creditId: r.credit_id,
    outcome: r.outcome,
    kind: r.kind,
    validUntil: r.valid_until,
    withheldReason: r.withheld_reason,
  }));
  await auditMakeupSync(tx, session, rows, request);
  return rows;
}

export type MakeupPlaceSyncRow = { studentId: string; creditId: string; outcome: "used" | "released" };

type PlaceSyncDbRow = {
  student_id: string;
  enrolment_id: string;
  credit_id: string;
  class_enrolment_id: string;
  outcome: "used" | "released";
  kind: MakeupCreditKind;
  mark: "present" | "late" | "absent" | "excused";
};

/**
 * Attendance on a make-up place moves the credit it spends (#126 AC4, architecture.md §4 "Migrated:
 * make-up scheduling"): present or late -> used, absent or excused -> available (also from used,
 * when a mark is corrected). Calls app_makeup_credit_sync_places once for the students whose mark
 * was inserted or changed and writes one `makeup_credit.used` / `.released` entry per row. Call it
 * inside the save's savepoint right after syncMakeupMarks; it returns nothing for a session
 * without make-up places. A database refusal propagates (23514 makeup_place_credit_moved).
 */
export async function syncMakeupPlaces(
  tx: Tx,
  session: MakeupSyncSession,
  studentIds: readonly string[],
  request?: AuditRequest,
): Promise<MakeupPlaceSyncRow[]> {
  if (studentIds.length === 0) return [];
  const ids = sql`array[${sql.join(studentIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  const raw = (await tx.execute(
    sql`select student_id, enrolment_id, credit_id, class_enrolment_id, outcome, kind, mark
          from app_makeup_credit_sync_places(${session.sessionId}::uuid, ${ids})`,
  )) as unknown as PlaceSyncDbRow[];
  for (const r of raw) {
    const common = {
      enrolmentId: r.enrolment_id,
      studentId: r.student_id,
      kind: r.kind,
      target: "place" as const,
      classId: session.classId,
      roomBookingId: null,
      makeupOn: session.missedOn,
    };
    await writeAudit(tx, {
      action: r.outcome === "used" ? "makeup_credit.used" : "makeup_credit.released",
      entityType: "makeup_credit",
      entityId: r.credit_id,
      branchId: session.branchId,
      metadata: r.outcome === "used" ? common : { ...common, mark: r.mark === "absent" ? "absent" : "excused" },
      request,
    });
  }
  return raw.map((r) => ({ studentId: r.student_id, creditId: r.credit_id, outcome: r.outcome }));
}

/** One audit entry per row that changed something; `existing` and `not_eligible` write nothing. */
export async function auditMakeupSync(tx: Tx, session: MakeupSyncSession, rows: readonly MakeupSyncRow[], request?: AuditRequest): Promise<void> {
  const base = { branchId: session.branchId, request };
  const common = (r: MakeupSyncRow) => ({ enrolmentId: r.enrolmentId, studentId: r.studentId, classId: session.classId, missedOn: session.missedOn });
  for (const r of rows) {
    if (r.outcome === "created" && r.creditId) {
      await writeAudit(tx, {
        action: "makeup_credit.created",
        entityType: "makeup_credit",
        entityId: r.creditId,
        ...base,
        metadata: { ...common(r), validUntil: r.validUntil },
      });
    } else if (r.outcome === "withheld" && r.attendanceId && r.withheldReason) {
      // heldCount / maxHeld are not returned to the save: omitted.
      await writeAudit(tx, {
        action: "makeup_credit.withheld",
        entityType: "attendance",
        entityId: r.attendanceId,
        ...base,
        metadata: { ...common(r), reason: r.withheldReason },
      });
    } else if (r.outcome === "cancelled" && r.creditId && r.kind) {
      await writeAudit(tx, {
        action: "makeup_credit.cancelled",
        entityType: "makeup_credit",
        entityId: r.creditId,
        ...base,
        metadata: { ...common(r), kind: r.kind },
      });
    }
  }
}

export type ExpiredCredit = {
  creditId: string;
  branchId: string;
  enrolmentId: string;
  studentId: string;
  kind: MakeupCreditKind;
  /** Last local day the credit could be used. */
  validUntil: string;
};

/**
 * The daily expiry (system actor only): expires every available credit past its date and returns
 * them with the local last day of validity. The caller writes the audit entries (auditMakeupExpiry)
 * in the same transaction.
 */
export async function runMakeupExpiry(tx: Tx): Promise<ExpiredCredit[]> {
  const rows = (await tx.execute(sql`
    select x.credit_id, x.branch_id, x.enrolment_id, x.student_id, x.kind,
           ((x.expires_at at time zone t.time_zone)::date - 1)::text as valid_until
      from app_makeup_credit_expire_due() x
      cross join tenant t
     where t.id = app_current_tenant_id()`)) as unknown as {
    credit_id: string;
    branch_id: string;
    enrolment_id: string;
    student_id: string;
    kind: MakeupCreditKind;
    valid_until: string;
  }[];
  return rows.map((r) => ({
    creditId: r.credit_id,
    branchId: r.branch_id,
    enrolmentId: r.enrolment_id,
    studentId: r.student_id,
    kind: r.kind,
    validUntil: r.valid_until,
  }));
}

/** One `makeup_credit.expired` entry per credit (actor system by default in a system transaction). */
export async function auditMakeupExpiry(tx: Tx, expired: readonly ExpiredCredit[], opts: { actor?: AuditActor } = {}): Promise<void> {
  for (const c of expired) {
    await writeAudit(tx, {
      action: "makeup_credit.expired",
      entityType: "makeup_credit",
      entityId: c.creditId,
      branchId: c.branchId,
      actor: opts.actor,
      metadata: { enrolmentId: c.enrolmentId, studentId: c.studentId, kind: c.kind, validUntil: c.validUntil },
    });
  }
}
