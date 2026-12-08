import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { appUser, pause, type PauseStatus, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { pauseLengthDays, type PausePeriod } from "./pause-model";

// Slice A pause contract (issue #123, migrations 0050 and 0054; architecture.md "Migrated: pause
// effects"). Thin wrappers over the `pause` table; the database is the real control: row security
// (owner and branch manager write, owner/manager/accountant read), pause_guard (overlap, inside the
// enrolment's dates, attendance already taken, the longest pause for a branch manager) and
// pause_stamp (only the end date and the status change). A pause never writes class_enrolment, the
// enrolment or the end date: readers skip paused days at query time.
// Callers pass the transaction from withTenant(), validate and authorise first and map PAUSE_DB_ERRORS.

/**
 * Constraint names on the pause errors (err.cause.constraint_name); `code` is the SQLSTATE. A 42501
 * without a constraint name is row security (role or branch): a refusal, 403.
 */
export const PAUSE_DB_ERRORS = {
  /** 42501, DETAIL `max_days=<n>`: longer than `pauses.max_days` for a branch manager. */
  ownerRequired: "pause_owner_required",
  /** 23514: only an active enrolment can be paused. */
  notActive: "pause_enrolment_not_active",
  /** 23514, DETAIL `start_date= end_date=`. */
  outsideEnrolment: "pause_outside_enrolment",
  /** 23514, DETAIL `first_day=YYYY-MM-DD`: attendance already taken on a day of the pause. */
  attendanceTaken: "pause_attendance_taken",
  /** 23P01 */
  overlap: "pause_overlap",
  /** 23514: a cancelled pause stays cancelled. */
  cancelledFinal: "pause_cancelled_final",
  /** 23514: only the end date and the status change. */
  immutable: "pause_immutable",
  /** 23514: ends_on < starts_on. */
  dates: "pause_dates_check",
  /** 23514: reason empty, untrimmed or over 500 characters. */
  reason: "pause_reason_check",
} as const;

const detailOf = (err: unknown): string | null => {
  const e = err as { detail?: unknown; cause?: { detail?: unknown } } | null;
  const d = e?.cause?.detail ?? e?.detail;
  return typeof d === "string" ? d : null;
};

/** `max_days=<n>` of a `pause_owner_required` error, or null. */
export function pauseMaxDaysOf(err: unknown): number | null {
  const m = /\bmax_days=(\d+)\b/.exec(detailOf(err) ?? "");
  return m ? Number(m[1]) : null;
}

/** `first_day=YYYY-MM-DD` of a `pause_attendance_taken` error, or null. */
export function pauseFirstDayOf(err: unknown): string | null {
  const m = /\bfirst_day=(\d{4}-\d{2}-\d{2})\b/.exec(detailOf(err) ?? "");
  return m ? m[1] : null;
}

export type PauseLine = {
  id: string;
  enrolmentId: string;
  branchId: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  /** Courses sold by sessions: the sessions left when the pause began and kept for its length. */
  sessionsFrozen: number | null;
  status: PauseStatus;
  createdByName: string | null;
  cancelledByName: string | null;
  cancelledAt: Date | null;
  createdAt: Date;
  version: number;
};

/** The pauses of an enrolment, newest first (readers: owner, branch manager, accountant; others get none). */
export async function listEnrolmentPauses(tx: Tx, enrolmentId: string): Promise<PauseLine[]> {
  const creator = alias(appUser, "pause_creator");
  const canceller = alias(appUser, "pause_canceller");
  return tx
    .select({
      id: pause.id,
      enrolmentId: pause.enrolmentId,
      branchId: pause.branchId,
      startsOn: pause.startsOn,
      endsOn: pause.endsOn,
      reason: pause.reason,
      sessionsFrozen: pause.sessionsFrozen,
      status: pause.status,
      createdByName: creator.fullName,
      cancelledByName: canceller.fullName,
      cancelledAt: pause.cancelledAt,
      createdAt: pause.createdAt,
      version: pause.version,
    })
    .from(pause)
    .leftJoin(creator, and(eq(creator.tenantId, pause.tenantId), eq(creator.id, pause.createdBy)))
    .leftJoin(canceller, and(eq(canceller.tenantId, pause.tenantId), eq(canceller.id, pause.cancelledBy)))
    .where(eq(pause.enrolmentId, enrolmentId))
    .orderBy(desc(pause.startsOn), asc(pause.id));
}

/** One pause as stored, or null when hidden from the caller. */
export async function getPause(tx: Tx, pauseId: string) {
  const [r] = await tx.select().from(pause).where(eq(pause.id, pauseId));
  return r ?? null;
}

export type NewPause = {
  tenantId: string;
  enrolmentId: string;
  branchId: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  /** Courses sold by sessions: sessions left as of the day before `startsOn`; null for months. */
  sessionsFrozen: number | null;
};

/** Inserts a pause and writes `enrolment.paused` (dates and length only: the reason stays on the row). */
export async function insertPause(tx: Tx, input: NewPause, request?: AuditRequest): Promise<{ id: string; version: number }> {
  const [row] = await tx
    .insert(pause)
    .values({
      tenantId: input.tenantId,
      branchId: input.branchId,
      enrolmentId: input.enrolmentId,
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      reason: input.reason,
      sessionsFrozen: input.sessionsFrozen,
    })
    .returning({ id: pause.id, version: pause.version });
  await writeAudit(tx, {
    action: "enrolment.paused",
    entityType: "pause",
    entityId: row.id,
    branchId: input.branchId,
    metadata: { enrolmentId: input.enrolmentId, startsOn: input.startsOn, endsOn: input.endsOn, days: pauseLengthDays(input.startsOn, input.endsOn) },
    request,
  });
  return row;
}

/**
 * Sets a new end date (longer or shorter) on an active pause, or cancels it, when the stored version
 * is `version`. Returns the new version, or null when the row changed meanwhile (or is not visible).
 * Writes `enrolment.pause_changed`.
 */
export async function updatePause(
  tx: Tx,
  input: { id: string; enrolmentId: string; branchId: string; version: number; change: { endsOn: string } | { cancel: true } },
  request?: AuditRequest,
): Promise<number | null> {
  const set =
    "cancel" in input.change
      ? { status: "cancelled" as const, version: sql`${pause.version} + 1` }
      : { endsOn: input.change.endsOn, version: sql`${pause.version} + 1` };
  const [row] = await tx
    .update(pause)
    .set(set)
    .where(and(eq(pause.id, input.id), eq(pause.version, input.version), eq(pause.status, "active")))
    .returning({ version: pause.version });
  if (!row) return null;
  await writeAudit(tx, {
    action: "enrolment.pause_changed",
    entityType: "pause",
    entityId: input.id,
    branchId: input.branchId,
    metadata: "cancel" in input.change ? { enrolmentId: input.enrolmentId, cancelled: true } : { enrolmentId: input.enrolmentId, endsOn: input.change.endsOn, cancelled: false },
    request,
  });
  return row.version;
}

/**
 * The dates of the ACTIVE pauses of enrolments, for any signed-in staff role (app_enrolment_pause_periods,
 * 0054: no reason; only enrolments of the caller's branches). At most 1000 ids per call.
 */
export async function readPausePeriods(tx: Tx, enrolmentIds: readonly string[]): Promise<Map<string, PausePeriod[]>> {
  const out = new Map<string, PausePeriod[]>();
  if (enrolmentIds.length === 0) return out;
  for (let i = 0; i < enrolmentIds.length; i += 1000) {
    const chunk = enrolmentIds.slice(i, i + 1000);
    const list = sql.join(chunk.map((id) => sql`${id}`), sql`, `);
    const rows = (await tx.execute(
      sql`select enrolment_id, starts_on::text as starts_on, ends_on::text as ends_on from app_enrolment_pause_periods(array[${list}]::uuid[])`,
    )) as unknown as { enrolment_id: string; starts_on: string; ends_on: string }[];
    for (const r of rows) {
      const list2 = out.get(r.enrolment_id) ?? [];
      list2.push({ startsOn: r.starts_on, endsOn: r.ends_on });
      out.set(r.enrolment_id, list2);
    }
  }
  return out;
}

export type PauseReturnState = "returns" | "class_ended" | "no_class";

export type PauseReturnRow = {
  pauseId: string;
  enrolmentId: string;
  studentId: string;
  branchId: string;
  startsOn: string;
  endsOn: string;
  returnOn: string;
  state: PauseReturnState;
  classId: string | null;
  nextSessionAt: Date | null;
};

/** Constraint names of app_pause_returns. */
export const PAUSE_RETURNS_DB_ERRORS = { role: "pause_returns_role", filter: "pause_returns_filter" } as const;

/** Pauses ending in [from, to] (local dates) at the branches given, with where each student goes back to (AC3). */
export async function listPauseReturns(tx: Tx, input: { branchIds: readonly string[] | null; from: string; to: string }): Promise<PauseReturnRow[]> {
  const branches =
    input.branchIds === null ? sql`null::uuid[]` : sql`array[${sql.join(input.branchIds.map((b) => sql`${b}`), sql`, `)}]::uuid[]`;
  const rows = (await tx.execute(
    sql`select pause_id, enrolment_id, student_id, branch_id, starts_on::text as starts_on, ends_on::text as ends_on,
               return_on::text as return_on, return_state, class_id, next_session_at
          from app_pause_returns(${branches}, ${input.from}::date, ${input.to}::date)`,
  )) as unknown as {
    pause_id: string;
    enrolment_id: string;
    student_id: string;
    branch_id: string;
    starts_on: string;
    ends_on: string;
    return_on: string;
    return_state: PauseReturnState;
    class_id: string | null;
    next_session_at: string | Date | null;
  }[];
  return rows.map((r) => ({
    pauseId: r.pause_id,
    enrolmentId: r.enrolment_id,
    studentId: r.student_id,
    branchId: r.branch_id,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    returnOn: r.return_on,
    state: r.return_state,
    classId: r.class_id,
    nextSessionAt: r.next_session_at === null ? null : new Date(r.next_session_at),
  }));
}

/** Active pauses of one enrolment as dates only (the readers of money rules take this shape). */
export async function activePausesOf(tx: Tx, enrolmentIds: readonly string[]): Promise<Map<string, PausePeriod[]>> {
  const out = new Map<string, PausePeriod[]>();
  if (enrolmentIds.length === 0) return out;
  const rows = await tx
    .select({ enrolmentId: pause.enrolmentId, startsOn: pause.startsOn, endsOn: pause.endsOn })
    .from(pause)
    .where(and(inArray(pause.enrolmentId, [...enrolmentIds]), eq(pause.status, "active")))
    .orderBy(asc(pause.startsOn));
  for (const r of rows) out.set(r.enrolmentId, [...(out.get(r.enrolmentId) ?? []), { startsOn: r.startsOn, endsOn: r.endsOn }]);
  return out;
}
