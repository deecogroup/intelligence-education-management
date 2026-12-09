// Pause an enrolment (issue #123, slice A; architecture.md §4 "Migrated: pause effects"; defaults
// rows 11, 116, 117, 136 to 139). Rules:
// - Who (AC5): the owner, or a branch manager of the enrolment's branch (permission map `pauses`;
//   the database checks again: pause_insert / pause_update). The accountant reads (with the
//   reason), sales, HR and teachers get 403 (audited by handleStaffAction) before anything is looked
//   up. An enrolment of another branch or center is `not_found`.
// - AC1: a pause is one `pause` row. Nothing else is written: the student keeps the class place and
//   readers skip paused days at query time (rosters, attendance, absent notices, make-up credits,
//   portal timetable, queued messages). Attendance already taken on a day of the pause blocks it.
// - AC2: sold by sessions, the sessions left are recorded on the pause (frozen: purchased - used as
//   of the day before it starts, the refund rule's count); sold by months, the planned end moves by
//   the paused days when the setting `pauses.extend_month_courses` is on (computed, never stored).
// - AC3: the screen and the returns list show, for each pause ending soon, whether the student goes
//   back to a class with a session left, or the class has ended, or there is no class. Staff are
//   alerted by the list; nothing is sent and no task is created (row 139).
// - AC4: a pause longer than the setting `pauses.max_days` (default 60) is the owner's.
//   A branch manager may always shorten or cancel a pause.
// - Cancelling or shortening changes the answer of every reader at once; a cancelled pause stays.
import { and, eq, inArray } from "drizzle-orm";
import { branch, course, enrolment, schoolClass, student, type BillingUnit, type PauseStatus, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings/read";
import { tenantToday } from "@/features/students/service";
import { cleanNote, noteLength } from "@/features/payments/form";
import { sessionsReturnedOf } from "@/features/refunds/service";
import {
  addDays,
  getPause,
  insertPause,
  listEnrolmentPauses as readEnrolmentPauses,
  listEnrolmentRefunds,
  listPauseReturns as readPauseReturns,
  pauseFirstDayOf,
  pauseLengthDays,
  pauseMaxDaysOf,
  PAUSE_DB_ERRORS as E,
  plannedEndDate,
  readPausePeriods,
  readProposalBasis,
  sessionsLeftOf,
  updatePause,
  type PauseLine,
  type PausePeriod,
  type PauseReturnRow,
  type PauseReturnState,
} from "@/modules/records";
import {
  cancelPauseSchema,
  changePauseEndSchema,
  endPauseTodaySchema,
  PAUSE_REASON_MAX,
  pauseEnrolmentSchema,
  pauseReturnsSchema,
  RETURNS_DAYS_AHEAD,
  RETURNS_DAYS_BACK,
} from "./form";

export type PauseDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const FIELD_NAMES: Record<string, string> = { startsOn: "startsOn", endsOn: "endsOn", reason: "reason" };

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = FIELD_NAMES[String(i.path[0] ?? "")] ?? String(i.path[0] ?? "");
    if (!fields[key] && /^(pause\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  return fail("validation.invalid", { fields });
}

/** The database's refusals of a pause, as answers. Throws ForbiddenError for a refused role or branch. */
function mapPauseError(err: unknown, refuse: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  switch (c.constraint_name) {
    case E.ownerRequired: {
      const maxDays = pauseMaxDaysOf(err);
      return fail("pause.owner_required", maxDays !== null ? { meta: { maxDays } } : {});
    }
    case E.notActive:
      return fail("pause.not_active");
    case E.outsideEnrolment:
      return fail("pause.outside_enrolment");
    case E.attendanceTaken: {
      const firstDay = pauseFirstDayOf(err);
      return fail("pause.attendance_taken", firstDay ? { meta: { firstDay } } : {});
    }
    case E.overlap:
      return fail("pause.overlap");
    case E.cancelledFinal:
      return fail("pause.cancelled");
    case E.dates:
      return fail("validation.invalid", { fields: { endsOn: "pause.end_before_start" } });
    case E.reason:
      return fail("validation.invalid", { fields: { reason: "validation.too_long" } });
  }
  if (c.code === "23P01") return fail("pause.overlap");
  if (c.code === "42501") throw refuse();
  return null;
}

export type PauseDone = { pauseId: string; enrolmentId: string; version: number; days: number; sessionsFrozen: number | null };
/** A pause's new end or its cancellation; enrolmentId names the enrolment for the overdue sync (#257). */
export type PauseChanged = { pauseId: string; enrolmentId: string; version: number; cancelled: boolean };

/** Pauses an enrolment from `startsOn` to `endsOn` (AC1, AC2, AC4, AC5). */
export async function pauseEnrolment(deps: PauseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PauseDone>> {
  // AC5: sales, HR, teachers and the accountant are refused before anything is looked up.
  authorize(ctx, "write", "pauses", null, entity());
  const parsed = pauseEnrolmentSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  if (input.endsOn < input.startsOn) return fail("validation.invalid", { fields: { endsOn: "pause.end_before_start" } });
  const reason = cleanNote(input.reason);
  if (reason === null) return fail("validation.invalid", { fields: { reason: "pause.reason_required" } });
  if (noteLength(reason) > PAUSE_REASON_MAX) return fail("validation.invalid", { fields: { reason: "validation.too_long" } });
  const { tx } = deps;

  const enrolmentId = input.enrolmentId.toLowerCase();
  const [e] = await tx
    .select({ id: enrolment.id, branchId: enrolment.branchId, status: enrolment.status, courseId: enrolment.courseId })
    .from(enrolment)
    .where(eq(enrolment.id, enrolmentId));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "pauses", e.branchId, entity(e.id));
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "pauses", branchId: e.branchId, reason: "role", entity: { type: "enrolment", id: e.id } });
  if (e.status !== "active") return fail("pause.not_active");

  // The longest pause for a branch manager, checked here for a clear answer; the database checks again.
  const days = pauseLengthDays(input.startsOn, input.endsOn);
  const settings = await getTenantSettings(tx, ["pauses.max_days"]);
  const maxDays = settings["pauses.max_days"];
  if (ctx.role !== "owner" && days > maxDays) return fail("pause.owner_required", { meta: { maxDays } });

  // AC2: sold by sessions, the sessions left as of the day before the pause are kept (frozen).
  const [c] = await tx.select({ billingUnit: course.billingUnit }).from(course).where(eq(course.id, e.courseId));
  let sessionsFrozen: number | null = null;
  if (c?.billingUnit === "sessions") sessionsFrozen = await sessionsLeftOn(tx, ctx, { id: e.id, branchId: e.branchId }, input.startsOn);

  try {
    const row = await tx.transaction((sp) =>
      insertPause(sp, { tenantId: ctx.tenantId, enrolmentId: e.id, branchId: e.branchId, startsOn: input.startsOn, endsOn: input.endsOn, reason, sessionsFrozen }, deps.request),
    );
    return ok({ pauseId: row.id, enrolmentId: e.id, version: row.version, days, sessionsFrozen });
  } catch (err) {
    const mapped = mapPauseError(err, refuse);
    if (mapped) return mapped;
    throw err;
  }
}

/** Sessions of the enrolment left on the evening before `day` (purchased - used - given back), or null when not known. */
async function sessionsLeftOn(tx: Tx, ctx: PermissionContext, e: { id: string; branchId: string }, day: string): Promise<number | null> {
  const basis = await readProposalBasis(tx, ctx, { enrolmentId: e.id, branchId: e.branchId, effectiveOn: day });
  if (!basis || basis.billingUnit !== "sessions" || basis.sessionsPurchased === null) return null;
  const refunds = await listEnrolmentRefunds(tx, e.id);
  return sessionsLeftOf({ purchased: basis.sessionsPurchased, attended: basis.attended, expiredCredits: basis.expiredCredits, returned: sessionsReturnedOf(refunds) });
}

type PauseRow = NonNullable<Awaited<ReturnType<typeof getPause>>>;

/** The pause as stored, checked against the user's right at its branch; null when hidden. */
async function loadPauseForWrite(tx: Tx, ctx: PermissionContext, pauseId: string): Promise<{ row: PauseRow; refuse: () => ForbiddenError } | null> {
  const row = await getPause(tx, pauseId.toLowerCase());
  if (!row) return null;
  authorize(ctx, "write", "pauses", row.branchId, entity(row.enrolmentId));
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "pauses", branchId: row.branchId, reason: "role", entity: { type: "enrolment", id: row.enrolmentId } });
  return { row, refuse };
}

/** The new version, or the answer for a pause that changed meanwhile. */
async function applyChange(
  deps: PauseDeps,
  row: PauseRow,
  version: number,
  change: { endsOn: string } | { cancel: true },
  refuse: () => ForbiddenError,
): Promise<Result<PauseChanged>> {
  const { tx } = deps;
  if (row.status === "cancelled") return fail("pause.cancelled");
  if (row.version !== version) return fail("conflict.stale");
  try {
    const next = await tx.transaction((sp) => updatePause(sp, { id: row.id, enrolmentId: row.enrolmentId, branchId: row.branchId, version, change }, deps.request));
    if (next === null) {
      const again = await getPause(tx, row.id);
      return again?.status === "cancelled" ? fail("pause.cancelled") : fail("conflict.stale");
    }
    return ok({ pauseId: row.id, enrolmentId: row.enrolmentId, version: next, cancelled: "cancel" in change });
  } catch (err) {
    const mapped = mapPauseError(err, refuse);
    if (mapped) return mapped;
    throw err;
  }
}

/** Sets a new end date, longer or shorter (a branch manager may always shorten; longer than the limit is the owner's). */
export async function changePauseEnd(deps: PauseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PauseChanged>> {
  authorize(ctx, "write", "pauses", null, entity());
  const parsed = changePauseEndSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const loaded = await loadPauseForWrite(deps.tx, ctx, parsed.data.pauseId);
  if (!loaded) return fail("not_found");
  const { row, refuse } = loaded;
  if (row.status === "cancelled") return fail("pause.cancelled");
  if (parsed.data.endsOn < row.startsOn) return fail("validation.invalid", { fields: { endsOn: "pause.end_before_start" } });
  if (parsed.data.endsOn === row.endsOn) return fail("pause.nothing_to_change");
  // Not before yesterday (the latest end endPauseToday sets): earlier would make days already paused expected again on past rosters.
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (parsed.data.endsOn < addDays(today, -1)) return fail("pause.past_end", { fields: { endsOn: "pause.past_end" } });
  return applyChange(deps, row, parsed.data.version, { endsOn: parsed.data.endsOn }, refuse);
}

/** Cancels a pause (it stays in the list as cancelled; every reader treats the student as expected again at once). */
export async function cancelPause(deps: PauseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PauseChanged>> {
  authorize(ctx, "write", "pauses", null, entity());
  const parsed = cancelPauseSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const loaded = await loadPauseForWrite(deps.tx, ctx, parsed.data.pauseId);
  if (!loaded) return fail("not_found");
  return applyChange(deps, loaded.row, parsed.data.version, { cancel: true }, loaded.refuse);
}

/**
 * Ends the pause today: the last paused day becomes yesterday (changePauseEnd), or the pause is
 * cancelled when it has not started yet. The student is expected again from today.
 */
export async function endPauseToday(deps: PauseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PauseChanged>> {
  authorize(ctx, "write", "pauses", null, entity());
  const parsed = endPauseTodaySchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const loaded = await loadPauseForWrite(deps.tx, ctx, parsed.data.pauseId);
  if (!loaded) return fail("not_found");
  const { row, refuse } = loaded;
  if (row.status === "cancelled") return fail("pause.cancelled");
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (row.endsOn < today) return fail("pause.nothing_to_change");
  const lastDay = addDays(today, -1);
  return applyChange(deps, row, parsed.data.version, lastDay < row.startsOn ? { cancel: true } : { endsOn: lastDay }, refuse);
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/** The pauses of an enrolment, newest first; owner, branch manager and accountant of its branch. */
export async function listEnrolmentPauses(deps: PauseDeps, ctx: PermissionContext, enrolmentId: string): Promise<Result<{ pauses: PauseLine[] }>> {
  authorize(ctx, "read", "pauses", null, entity());
  const { tx } = deps;
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, enrolmentId.toLowerCase()));
  if (!e) return fail("not_found");
  authorize(ctx, "read", "pauses", e.branchId, entity(e.id));
  return ok({ pauses: await readEnrolmentPauses(tx, e.id) });
}

export type PauseReturnItem = PauseReturnRow & {
  studentName: string;
  studentCode: string;
  branchName: string;
  courseName: string;
  className: string | null;
  /** The student has no class to go back to (the highlighted states of the list). */
  alert: boolean;
};

/**
 * AC3: pauses ending from `from` to `to` (default: from 7 days ago to 14 days ahead, row 139) at the
 * user's branches (or one branch), with where each student goes back to. Owner, branch manager and
 * accountant; sales, HR and teachers get 403.
 */
export async function listPauseReturns(deps: PauseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ from: string; to: string; timeZone: string; items: PauseReturnItem[] }>> {
  authorize(ctx, "read", "pauses", null, { entity: { type: "tenant" } });
  const parsed = pauseReturnsSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const allowed = allowedBranchIdsFor(ctx, "read", "pauses");
  let branchIds = allowed;
  if (parsed.data.branchId) {
    const b = parsed.data.branchId.toLowerCase();
    authorize(ctx, "read", "pauses", b, { entity: { type: "branch", id: b } });
    branchIds = [b];
  }
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const from = parsed.data.from ?? addDays(today, -RETURNS_DAYS_BACK);
  const to = parsed.data.to ?? addDays(today, RETURNS_DAYS_AHEAD);
  if (to < from || pauseLengthDays(from, to) > 367) return fail("validation.invalid", { fields: { to: "pause.invalid_date" } });
  if (branchIds.length === 0) return ok({ from, to, timeZone, items: [] });
  const rows = await readPauseReturns(tx, { branchIds, from, to });
  return ok({ from, to, timeZone, items: await withNames(tx, rows) });
}

async function withNames(tx: Tx, rows: PauseReturnRow[]): Promise<PauseReturnItem[]> {
  if (rows.length === 0) return [];
  const enrolmentIds = [...new Set(rows.map((r) => r.enrolmentId))];
  const info = await tx
    .select({ id: enrolment.id, courseName: course.name, studentName: student.fullName, studentCode: student.studentCode })
    .from(enrolment)
    .innerJoin(course, and(eq(course.tenantId, enrolment.tenantId), eq(course.id, enrolment.courseId)))
    .innerJoin(student, and(eq(student.tenantId, enrolment.tenantId), eq(student.id, enrolment.studentId)))
    .where(inArray(enrolment.id, enrolmentIds));
  const branchIds = [...new Set(rows.map((r) => r.branchId))];
  const branches = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, branchIds));
  const classIds = [...new Set(rows.map((r) => r.classId).filter((x): x is string => x !== null))];
  const classes = classIds.length ? await tx.select({ id: schoolClass.id, name: schoolClass.name }).from(schoolClass).where(inArray(schoolClass.id, classIds)) : [];
  const byE = new Map(info.map((i) => [i.id, i]));
  const byB = new Map(branches.map((b) => [b.id, b.name]));
  const byC = new Map(classes.map((c) => [c.id, c.name]));
  return rows.map((r) => ({
    ...r,
    studentName: byE.get(r.enrolmentId)?.studentName ?? "",
    studentCode: byE.get(r.enrolmentId)?.studentCode ?? "",
    courseName: byE.get(r.enrolmentId)?.courseName ?? "",
    branchName: byB.get(r.branchId) ?? "",
    className: r.classId ? (byC.get(r.classId) ?? null) : null,
    alert: r.state !== "returns",
  }));
}

// ---------------------------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------------------------

export type PlannedEnd = {
  billingUnit: BillingUnit;
  /** Setting `pauses.extend_month_courses` (defaults row 137). */
  extendMonthCourses: boolean;
  /** Month courses: start + months - 1 day (or the stored end date), plus the paused days when the setting is on. Null for sessions or when not known. */
  plannedEnd: string | null;
  /** The end without pauses; null when not known. */
  baseEnd: string | null;
  /** Days of the active pauses (any role may see the dates, not the reason). */
  pausedDays: number;
};

/** The planned end of an enrolment's course (AC2). Dates only: any signed-in staff role. Null when the enrolment is not readable. */
export async function getPlannedEnd(tx: Tx, enrolmentId: string): Promise<PlannedEnd | null> {
  const [e] = await tx
    .select({
      id: enrolment.id,
      status: enrolment.status,
      startDate: enrolment.startDate,
      endDate: enrolment.endDate,
      billingUnit: course.billingUnit,
      monthCount: course.monthCount,
    })
    .from(enrolment)
    .innerJoin(course, and(eq(course.tenantId, enrolment.tenantId), eq(course.id, enrolment.courseId)))
    .where(eq(enrolment.id, enrolmentId));
  if (!e) return null;
  const settings = await getTenantSettings(tx, ["pauses.extend_month_courses"]);
  const extend = settings["pauses.extend_month_courses"];
  const periods = (await readPausePeriods(tx, [e.id])).get(e.id) ?? [];
  const common = { billingUnit: e.billingUnit, status: e.status, startDate: e.startDate, monthCount: e.monthCount, storedEndDate: e.endDate };
  const plannedEnd = plannedEndDate({ ...common, pauses: periods, extendMonthCourses: extend });
  const baseEnd = plannedEndDate({ ...common, pauses: [], extendMonthCourses: extend });
  const paused = periods.reduce((n, p) => n + pauseLengthDays(p.startsOn, p.endsOn), 0);
  return { billingUnit: e.billingUnit, extendMonthCourses: extend, plannedEnd, baseEnd, pausedDays: e.billingUnit === "months" && e.status === "active" && extend ? paused : 0 };
}

/** The pause card's window over an enrolment's own pause end dates stays within this many days (the database allows 367). */
const RETURNS_SCREEN_AHEAD = 350;

export type PausePhase = "upcoming" | "current" | "ended" | "cancelled";

export type PauseReturnInfo = { state: PauseReturnState; className: string | null; nextSessionAt: Date | null; returnOn: string };

export type PauseItem = {
  id: string;
  startsOn: string;
  endsOn: string;
  days: number;
  reason: string;
  sessionsFrozen: number | null;
  status: PauseStatus;
  phase: PausePhase;
  createdByName: string | null;
  cancelledByName: string | null;
  version: number;
  /** The user may change the end, end today or cancel (write right here; the pause is active and has not ended). */
  canChange: boolean;
  /** AC3: where the student goes back to; null for a cancelled or long-ended pause. */
  ret: PauseReturnInfo | null;
};

export type PauseScreen = {
  today: string;
  /** The center's time zone, to show session times. */
  timeZone: string;
  /** The user may pause, change and cancel pauses here (the enrolment may be finished). */
  canWrite: boolean;
  /** The enrolment is active and the user may pause it. */
  canPause: boolean;
  isOwner: boolean;
  maxDays: number;
  billingUnit: BillingUnit;
  /** Sessions left as of today (courses sold by sessions, when the user can see it); null otherwise. */
  sessionsLeft: number | null;
  end: PlannedEnd;
  pauses: PauseItem[];
};

const phaseOf = (p: Pick<PauseLine, "status" | "startsOn" | "endsOn">, today: string): PausePhase =>
  p.status === "cancelled" ? "cancelled" : p.endsOn < today ? "ended" : p.startsOn > today ? "upcoming" : "current";

/** What the pause card of an enrolment shows; null when the user may not read pauses here (sales, HR, teachers). */
export async function getPauseScreen(
  deps: PauseDeps,
  ctx: PermissionContext,
  e: { id: string; branchId: string; status: string },
  end: PlannedEnd,
): Promise<PauseScreen | null> {
  if (!can(ctx, "read", "pauses", e.branchId)) return null;
  const { tx } = deps;
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const settings = await getTenantSettings(tx, ["pauses.max_days"]);
  const lines = await readEnrolmentPauses(tx, e.id);
  const canWrite = can(ctx, "write", "pauses", e.branchId);
  const canPause = canWrite && e.status === "active";
  // Only this enrolment's active pauses that ended at most RETURNS_DAYS_BACK days ago or end later; the window is their own end dates.
  const ends = lines.filter((l) => l.status === "active" && l.endsOn >= addDays(today, -RETURNS_DAYS_BACK)).map((l) => l.endsOn).sort();
  const returns = ends.length
    ? await readPauseReturns(tx, { branchIds: [e.branchId], from: ends[0]!, to: ends[ends.length - 1]! <= addDays(ends[0]!, RETURNS_SCREEN_AHEAD) ? ends[ends.length - 1]! : addDays(ends[0]!, RETURNS_SCREEN_AHEAD) })
    : [];
  const mine = new Map(returns.filter((r) => r.enrolmentId === e.id).map((r) => [r.pauseId, r]));
  const classIds = [...new Set([...mine.values()].map((r) => r.classId).filter((x): x is string => x !== null))];
  const classes = classIds.length ? await tx.select({ id: schoolClass.id, name: schoolClass.name }).from(schoolClass).where(inArray(schoolClass.id, classIds)) : [];
  const className = new Map(classes.map((c) => [c.id, c.name]));
  const pauses: PauseItem[] = lines.map((l) => {
    const phase = phaseOf(l, today);
    const r = mine.get(l.id);
    return {
      id: l.id,
      startsOn: l.startsOn,
      endsOn: l.endsOn,
      days: pauseLengthDays(l.startsOn, l.endsOn),
      reason: l.reason,
      sessionsFrozen: l.sessionsFrozen,
      status: l.status,
      phase,
      createdByName: l.createdByName,
      cancelledByName: l.cancelledByName,
      version: l.version,
      canChange: canWrite && (phase === "upcoming" || phase === "current"),
      ret: r ? { state: r.state, className: r.classId ? (className.get(r.classId) ?? null) : null, nextSessionAt: r.nextSessionAt, returnOn: r.returnOn } : null,
    };
  });
  const sessionsLeft =
    canPause && end.billingUnit === "sessions" ? await sessionsLeftOn(tx, ctx, { id: e.id, branchId: e.branchId }, today) : null;
  return { today, timeZone, canWrite, canPause, isOwner: ctx.role === "owner", maxDays: settings["pauses.max_days"], billingUnit: end.billingUnit, sessionsLeft, end, pauses };
}

/** Whether a period list is empty or ends before `today`: used by the student profile to show only what is still ahead. */
export const upcomingPeriods = (periods: readonly PausePeriod[], today: string): PausePeriod[] => periods.filter((p) => p.endsOn >= today);
