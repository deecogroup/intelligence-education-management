// One-off session changes (issue #101, defaults rows 41, 87 and 242): move a session (date, time,
// room or teacher), cancel it (by default adding a replacement after the class's last session),
// or add an extra session. Contract: docs/specs/architecture.md section 4 "Migrated: one-off
// session changes".
// - Owner, branch manager and sales of the class's branch (`authorize(ctx, "write", "classes")`);
//   HR, accountant and teacher are refused (ForbiddenError, 403).
// - One transaction per save; lock order as #99: the class row, then the session. The session is
//   written first, then its `schedule_change` row (the database guard checks it describes the
//   session as it now is), then the lessons are linked again and planned_end_date follows.
// - Taught sessions, sessions with attendance and cancelled ones are never moved or cancelled
//   (409); a stale version is `conflict.stale`; a finished or cancelled class is closed.
// - A cancel, or a move to another local day, undoes the session's booked make-ups and trials (#399;
//   the database does it, ./session-guests.ts); the preview and the save name those guests.
// - Clashes (#100) are checked on the session the save creates or changes, with #100's override
//   rules (`classes.clashes`, `classes.clash_override_not_allowed`).
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  appUser,
  attendance,
  classPattern,
  classSession,
  holiday,
  room,
  MANUAL_SCHEDULE_CHANGE_REASON_CODES,
  SCHEDULE_NOTE_MAX,
  schoolClass,
  scheduleChange,
  teacher,
  type ClassSessionStatus,
  type ScheduleChangeKind,
  type ScheduleChangePatternSlot,
  type ScheduleChangeReasonCode,
  type Tx,
} from "@/db";
import { checkClashes } from "@/features/clashes/service";
import type { Clash, ClashDraft, ClashReport, ProposedSession } from "@/features/clashes/types";
import { CLASH_OVERRIDE_REASON_CODES, writeAudit, type AuditEntry, type AuditRequest, type SessionFlagProblem } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { CLASS_CHANGE_HISTORY_LIMIT } from "./history-limit";
import { relinkClassLessons } from "./lessons";
import { samePattern, toHhMm } from "./pattern";
import { listSessionGuests, settleSessionGuests } from "./session-guests";
import type { ClassNoticeField, SessionGuest } from "./session-guests-types";
import { replacementSlot, toLocal, type PlanSlot } from "./plan";
import {
  auditClashOverride,
  fieldErrors,
  gateClashes,
  guardFailure,
  isRoomTaken,
  lockTeacherAssignment,
  pgError,
  references,
  roomTakenFailure,
  tenantTimeZone,
  type ClassDeps,
  type Gate,
  type Proposal,
} from "./service";

export type SessionRef = { id: string; sequenceNo: number; startsAt: string; endsAt: string };
export type SessionChangeSaved = SessionRef & {
  version: number;
  changeId: string;
  status: "moved" | "cancelled" | "scheduled";
  clashWarnings: Clash[];
  plannedEndDate: string | null;
  /** #399: one-day guests of the session as they ended up; staff call the families. Empty for a same-day change and an added session. */
  guests: SessionGuest[];
};
/** `guests` (#399): whose bookings the save would undo (`released`), or who keeps the place although the lesson goes (`kept`). */
export type SessionChangePreview = ClashReport & { replacement: { startsAt: string; endsAt: string } | null; timeZone: string; guests: SessionGuest[] };
export type ScheduleChangeValues = { startsAt: string; endsAt: string; roomId: string | null; teacherId: string | null };
/** Kind `class_update` (#399): the class before and after one save, and whether the families are told. */
export type ClassUpdateValues = { startDate: string; slots: ScheduleChangePatternSlot[]; roomId: string | null; teacherId: string | null };
export type ClassUpdateView = {
  /** What the save changed (never empty). */
  fields: ClassNoticeField[];
  previous: ClassUpdateValues;
  next: ClassUpdateValues;
  /** "Đã thông báo" / "Chưa thông báo". */
  notified: boolean;
  /** Enrolled students whose family had agreed to messages at the save; null when not notified. */
  studentCount: number | null;
};
export type ScheduleChangeView = {
  id: string;
  classId: string;
  classSessionId: string | null;
  kind: ScheduleChangeKind;
  previous: ScheduleChangeValues | null;
  next: ScheduleChangeValues | null;
  reasonCode: ScheduleChangeReasonCode | null;
  reasonNote: string | null;
  replacesChangeId: string | null;
  changedBy: string | null;
  changedAt: string;
  /** Kind `class_update` only (then `classSessionId`, `previous` and `next` are null); null for a session's change. */
  classUpdate: ClassUpdateView | null;
};

const DAY_MS = 24 * 60 * 60_000;
const entity = (id?: string) => ({ entity: { type: "class" as const, id } });

// -------------------------------------------------------------------------------------------
// Input

const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const note = z
  .string()
  .trim()
  .max(SCHEDULE_NOTE_MAX)
  .nullish()
  .transform((v) => (v ? v : null));
const reasonCode = z.enum(MANUAL_SCHEDULE_CHANGE_REASON_CODES);
const clashOverride = z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish();
const times = { startsAt: instant, endsAt: instant };
// A refinement can run on a value whose fields failed already: only compare real dates.
const timesOk = (v: { startsAt: Date; endsAt: Date }) =>
  !(v.startsAt instanceof Date && v.endsAt instanceof Date) ||
  (v.endsAt.getTime() > v.startsAt.getTime() && v.endsAt.getTime() - v.startsAt.getTime() <= DAY_MS);
const timesIssue = { message: "validation.invalid", path: ["endsAt"] };

const moveShape = {
  id: z.uuid(),
  ...times,
  roomId: z.uuid().nullable(),
  teacherId: z.uuid().nullable(),
  reasonCode: reasonCode.nullish(),
  reasonNote: note,
  clashOverride,
};
export const moveSchema = z.strictObject({ ...moveShape, version: z.number().int().min(1) }).refine(timesOk, timesIssue);
const movePreviewSchema = z.strictObject({ action: z.literal("move"), ...moveShape, version: z.number().int().min(1).optional() }).refine(timesOk, timesIssue);

const cancelShape = { id: z.uuid(), reasonNote: note, addReplacement: z.boolean().default(true), clashOverride };
export const cancelSchema = z.strictObject({ ...cancelShape, version: z.number().int().min(1), reasonCode });
const cancelPreviewSchema = z.strictObject({ action: z.literal("cancel"), ...cancelShape, version: z.number().int().min(1).optional(), reasonCode: reasonCode.nullish() });

const addShape = {
  classId: z.uuid(),
  ...times,
  roomId: z.uuid().nullish(),
  teacherId: z.uuid().nullish(),
  reasonCode: reasonCode.nullish(),
  reasonNote: note,
  clashOverride,
};
export const addSchema = z.strictObject(addShape).refine(timesOk, timesIssue);
const addPreviewSchema = z.strictObject({ action: z.literal("add"), ...addShape }).refine(timesOk, timesIssue);

export type MoveInput = z.input<typeof moveSchema>;
export type CancelInput = z.input<typeof cancelSchema>;
export type AddInput = z.input<typeof addSchema>;
export type PreviewInput =
  | ({ action: "move" } & Omit<MoveInput, "version"> & { version?: number })
  | ({ action: "cancel" } & Omit<CancelInput, "version" | "reasonCode"> & { version?: number; reasonCode?: ScheduleChangeReasonCode | null })
  | ({ action: "add" } & AddInput);

const invalid = (error: z.ZodError) => fail("validation.invalid", { fields: fieldErrors(error) });

// -------------------------------------------------------------------------------------------
// Reads and locks

export type ClassRow = {
  id: string;
  branchId: string;
  status: string;
  teacherId: string | null;
  roomId: string | null;
  maxStudents: number;
};
export type SessionRow = {
  id: string;
  classId: string;
  branchId: string;
  sequenceNo: number;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  teacherId: string | null;
  substituteTeacherId: string | null;
  status: ClassSessionStatus;
  version: number;
};

/** The class (locked FOR UPDATE for a save). RLS: only classes of the user's branches. */
async function loadClass(tx: Tx, ctx: PermissionContext, classId: string, lock: boolean): Promise<ClassRow | null> {
  const query = tx
    .select({
      id: schoolClass.id,
      branchId: schoolClass.branchId,
      status: schoolClass.status,
      teacherId: schoolClass.teacherId,
      roomId: schoolClass.roomId,
      maxStudents: schoolClass.maxStudents,
    })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  const [row] = await (lock ? query.for("update") : query);
  return row ?? null;
}

const sessionColumns = {
  id: classSession.id,
  classId: classSession.classId,
  branchId: classSession.branchId,
  sequenceNo: classSession.sequenceNo,
  startsAt: classSession.startsAt,
  endsAt: classSession.endsAt,
  roomId: classSession.roomId,
  teacherId: classSession.teacherId,
  substituteTeacherId: classSession.substituteTeacherId,
  status: classSession.status,
  version: classSession.version,
};

/** Class and session of a session id, locked in the order class then session (a save). */
export async function loadClassAndSession(
  tx: Tx,
  ctx: PermissionContext,
  sessionId: string,
  lock: boolean,
): Promise<Result<{ cls: ClassRow; session: SessionRow }>> {
  const [head] = await tx
    .select({ classId: classSession.classId })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)));
  if (!head) return fail("not_found");
  const cls = await loadClass(tx, ctx, head.classId, lock);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "classes", cls.branchId, entity(cls.id));
  const query = tx
    .select(sessionColumns)
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)));
  const [session] = await (lock ? query.for("update") : query);
  if (!session) return fail("not_found");
  return ok({ cls, session });
}

const isClosed = (cls: ClassRow) => cls.status !== "planned" && cls.status !== "open";

/** The refusals of AC4 and the contract (step 3) for a session that is moved or cancelled. */
async function sessionRefusal(tx: Tx, ctx: PermissionContext, cls: ClassRow, s: SessionRow, version: number | undefined): Promise<Result<never> | null> {
  if (s.status === "taught") return fail("class_sessions.taught");
  const [att] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(attendance)
    .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.classSessionId, s.id)));
  if ((att?.n ?? 0) > 0) return fail("class_sessions.has_attendance");
  if (s.status === "cancelled") return fail("class_sessions.cancelled");
  if (isClosed(cls)) return fail("classes.class_closed");
  if (version !== undefined && s.version !== version) return fail("conflict.stale");
  return null;
}

/** Sales cannot put a session at a time that is already past; owner and branch managers can (row 242). */
const pastRefusal = (ctx: PermissionContext, startsAt: Date, now: Date): Result<never> | null =>
  ctx.role === "sales" && startsAt.getTime() <= now.getTime() ? fail("class_sessions.in_past", { fields: { startsAt: "class_sessions.in_past" } }) : null;

/** The teacher and room exist in the user's view (and the room is at the branch), else not found. */
async function referenceRefusal(tx: Tx, ctx: PermissionContext, cls: ClassRow, teacherId: string | null, roomId: string | null): Promise<Result<never> | null> {
  return (await references(tx, ctx, cls.branchId, teacherId, roomId)) ? null : fail("not_found");
}

// -------------------------------------------------------------------------------------------
// The replacement slot

async function replacementFor(tx: Tx, ctx: PermissionContext, cls: ClassRow, cancelled: SessionRow): Promise<{ startsAt: Date; endsAt: Date } | null> {
  const [slots, sessions] = await Promise.all([
    tx
      .select({ weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime, timeZone: classPattern.timeZone })
      .from(classPattern)
      .where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, cls.id))),
    tx
      .select({ id: classSession.id, startsAt: classSession.startsAt, status: classSession.status })
      .from(classSession)
      .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, cls.id))),
  ]);
  const live = sessions.filter((s) => s.id !== cancelled.id && s.status !== "cancelled");
  // After the last session that is not cancelled; with none left, after the session being replaced.
  const after = live.reduce<Date>((max, s) => (s.startsAt.getTime() > max.getTime() ? s.startsAt : max), live[0]?.startsAt ?? cancelled.startsAt);
  const closures = await tx
    .select({ branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), or(isNull(holiday.branchId), eq(holiday.branchId, cls.branchId))));
  const slot = replacementSlot({
    after,
    slots: slots as PlanSlot[],
    branchId: cls.branchId,
    closures,
    taken: sessions.map((s) => s.startsAt),
  });
  return slot ? { startsAt: slot.startsAt, endsAt: slot.endsAt } : null;
}

// -------------------------------------------------------------------------------------------
// What a save would do, shared by the saves and the preview

type Resolved =
  | { action: "move"; cls: ClassRow; session: SessionRow; startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null; clearSubstitute: boolean; draft: ClashDraft }
  | { action: "cancel"; cls: ClassRow; session: SessionRow; replacement: { startsAt: Date; endsAt: Date } | null; draft: ClashDraft | null }
  | { action: "add"; cls: ClassRow; startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null; draft: ClashDraft };

async function resolveMove(tx: Tx, ctx: PermissionContext, input: z.output<typeof moveSchema> | z.output<typeof movePreviewSchema>, lock: boolean, now: Date): Promise<Result<Resolved>> {
  authorize(ctx, "write", "classes", null, entity());
  const loaded = await loadClassAndSession(tx, ctx, input.id.toLowerCase(), lock);
  if (!loaded.ok) return loaded;
  const { cls, session } = loaded.data;
  const refusal = await sessionRefusal(tx, ctx, cls, session, input.version);
  if (refusal) return refusal;
  const unchanged =
    session.startsAt.getTime() === input.startsAt.getTime() &&
    session.endsAt.getTime() === input.endsAt.getTime() &&
    session.roomId === (input.roomId?.toLowerCase() ?? null) &&
    session.teacherId === (input.teacherId?.toLowerCase() ?? null);
  if (unchanged) return fail("validation.invalid");
  const past = pastRefusal(ctx, input.startsAt, now);
  if (past) return past;
  const roomId = input.roomId?.toLowerCase() ?? null;
  const teacherId = input.teacherId?.toLowerCase() ?? null;
  const refs = await referenceRefusal(tx, ctx, cls, teacherId, roomId);
  if (refs) return refs;
  // A new teacher who is the session's substitute simply teaches it: the substitute is cleared.
  const clearSubstitute = session.substituteTeacherId !== null && session.substituteTeacherId === teacherId;
  const effectiveTeacher = clearSubstitute ? teacherId : (session.substituteTeacherId ?? teacherId);
  const sessions: ProposedSession[] = [{ key: session.id, startsAt: input.startsAt, endsAt: input.endsAt, teacherId: effectiveTeacher, roomId }];
  const draft: ClashDraft = { branchId: cls.branchId, classId: cls.id, sessions, excludeSessionIds: [session.id], maxStudents: cls.maxStudents };
  return ok({ action: "move", cls, session, startsAt: input.startsAt, endsAt: input.endsAt, roomId, teacherId, clearSubstitute, draft });
}

async function resolveCancel(tx: Tx, ctx: PermissionContext, input: z.output<typeof cancelSchema> | z.output<typeof cancelPreviewSchema>, lock: boolean): Promise<Result<Resolved>> {
  authorize(ctx, "write", "classes", null, entity());
  const loaded = await loadClassAndSession(tx, ctx, input.id.toLowerCase(), lock);
  if (!loaded.ok) return loaded;
  const { cls, session } = loaded.data;
  const refusal = await sessionRefusal(tx, ctx, cls, session, input.version);
  if (refusal) return refusal;
  if (!input.addReplacement) return ok({ action: "cancel", cls, session, replacement: null, draft: null });
  const replacement = await replacementFor(tx, ctx, cls, session);
  // A class always has a weekly pattern; without a slot there is nothing to add: the planner unticks it.
  if (!replacement) return fail("validation.invalid", { fields: { addReplacement: "validation.invalid" } });
  const sessions: ProposedSession[] = [{ key: "replacement", startsAt: replacement.startsAt, endsAt: replacement.endsAt, teacherId: cls.teacherId, roomId: cls.roomId }];
  const draft: ClashDraft = { branchId: cls.branchId, classId: cls.id, sessions, excludeSessionIds: [session.id], maxStudents: cls.maxStudents };
  return ok({ action: "cancel", cls, session, replacement, draft });
}

async function resolveAdd(tx: Tx, ctx: PermissionContext, input: z.output<typeof addSchema>, lock: boolean, now: Date): Promise<Result<Resolved>> {
  authorize(ctx, "write", "classes", null, entity());
  const cls = await loadClass(tx, ctx, input.classId.toLowerCase(), lock);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "classes", cls.branchId, entity(cls.id));
  if (isClosed(cls)) return fail("classes.class_closed");
  const past = pastRefusal(ctx, input.startsAt, now);
  if (past) return past;
  const roomId = input.roomId === undefined ? cls.roomId : (input.roomId?.toLowerCase() ?? null);
  const teacherId = input.teacherId === undefined ? cls.teacherId : (input.teacherId?.toLowerCase() ?? null);
  const refs = await referenceRefusal(tx, ctx, cls, teacherId, roomId);
  if (refs) return refs;
  const sessions: ProposedSession[] = [{ key: "new", startsAt: input.startsAt, endsAt: input.endsAt, teacherId, roomId }];
  const draft: ClashDraft = { branchId: cls.branchId, classId: cls.id, sessions, maxStudents: cls.maxStudents };
  return ok({ action: "add", cls, startsAt: input.startsAt, endsAt: input.endsAt, roomId, teacherId, draft });
}

/** Takes the per-teacher lock of the lessons a draft proposes (after the class and session locks, before the clash check). */
async function lockDraftTeachers(tx: Tx, ctx: PermissionContext, draft: ClashDraft | null): Promise<void> {
  const ids = [...new Set((draft?.sessions ?? []).map((x) => x.teacherId).filter((t): t is string => t !== null))].sort();
  for (const id of ids) await lockTeacherAssignment(tx, ctx.tenantId, id);
}

const proposalOf = (draft: ClashDraft | null): Proposal => (draft ? { draft, plannedEndDate: null } : null);

// -------------------------------------------------------------------------------------------
// Writes

const iso = (d: Date) => d.toISOString();
const ref = (r: { id: string; sequenceNo: number; startsAt: Date; endsAt: Date }): SessionRef => ({ id: r.id, sequenceNo: r.sequenceNo, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt) });

/** A save's database refusals as the contract's answers; anything else is a bug and rethrows. */
async function writeFailure(tx: Tx, ctx: PermissionContext, e: unknown, draft: ClashDraft | null): Promise<Result<never>> {
  if (isRoomTaken(e)) return roomTakenFailure(tx, ctx, proposalOf(draft));
  const known = guardFailure(e);
  if (known) return known;
  const c = pgError(e);
  // One session of a class per start instant.
  if (c.code === "23505" && c.constraint_name === "class_session_tenant_class_starts_key") {
    return fail("validation.invalid", { fields: { startsAt: "validation.invalid" } });
  }
  // The closure was removed or changed between reading it and logging the cancel (#369).
  if (c.code === "23514" && c.constraint_name === "schedule_change_holiday_guard") return fail("conflict.stale");
  throw e;
}

/** The next sequence number of the class, read under the class lock (numbers are never reused). */
async function nextSequenceNo(tx: Tx, ctx: PermissionContext, classId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(${classSession.sequenceNo}), 0)::int` })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId)));
  return (row?.n ?? 0) + 1;
}

/** planned_end_date = local date of the last session that is not cancelled (derived: no class version bump). */
export async function updatePlannedEnd(tx: Tx, ctx: PermissionContext, classId: string): Promise<string | null> {
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const [last] = await tx
    .select({ startsAt: classSession.startsAt })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId), ne(classSession.status, "cancelled")))
    .orderBy(desc(classSession.startsAt))
    .limit(1);
  const plannedEndDate = last ? toLocal(last.startsAt, timeZone).date : null;
  await tx
    .update(schoolClass)
    .set({ plannedEndDate })
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  return plannedEndDate;
}

type ChangeRow = typeof scheduleChange.$inferInsert;
async function insertChange(tx: Tx, ctx: PermissionContext, row: Omit<ChangeRow, "tenantId" | "id" | "changedBy" | "changedAt">): Promise<string> {
  const [r] = await tx
    .insert(scheduleChange)
    .values({ ...row, tenantId: ctx.tenantId })
    .returning({ id: scheduleChange.id });
  return r.id;
}

async function insertSession(
  tx: Tx,
  ctx: PermissionContext,
  cls: ClassRow,
  v: { startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null },
  extra: { id?: string; flaggedAt?: Date | null } = {},
): Promise<{ id: string; sequenceNo: number; startsAt: Date; endsAt: Date; version: number }> {
  const sequenceNo = await nextSequenceNo(tx, ctx, cls.id);
  const [row] = await tx
    .insert(classSession)
    .values({
      ...(extra.id ? { id: extra.id } : {}),
      tenantId: ctx.tenantId,
      branchId: cls.branchId,
      classId: cls.id,
      sequenceNo,
      startsAt: v.startsAt,
      endsAt: v.endsAt,
      roomId: v.roomId,
      teacherId: v.teacherId,
      clashFlaggedAt: extra.flaggedAt ?? null,
    })
    .returning({ id: classSession.id, sequenceNo: classSession.sequenceNo, startsAt: classSession.startsAt, endsAt: classSession.endsAt, version: classSession.version });
  return row;
}

// -------------------------------------------------------------------------------------------
// Write steps shared with the closure re-plan (#102): the caller holds the class and session locks
// and runs them in a savepoint; relinking the lessons and the planned end stay with the caller.

export type WriteCtx = { ctx: PermissionContext; request?: AuditRequest };

type CancelOpts = { reasonCode: ScheduleChangeReasonCode; reasonNote?: string | null; holidayId?: string; /** The id the replacement will get (written to the entry), if any. */ replacementId?: string | null };
type CancelledSession = { id: string; startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null };

/** The log row of a cancelled session (also written set-based by the closure re-plan, #454). */
export function cancelChangeRow(cls: { id: string; branchId: string }, session: CancelledSession, opts: CancelOpts): Omit<ChangeRow, "tenantId" | "id" | "changedBy" | "changedAt"> {
  return {
    branchId: cls.branchId,
    classId: cls.id,
    classSessionId: session.id,
    kind: "cancelled",
    previousStartsAt: session.startsAt,
    previousEndsAt: session.endsAt,
    previousRoomId: session.roomId,
    previousTeacherId: session.teacherId,
    reasonCode: opts.reasonCode,
    reasonNote: opts.reasonNote ?? null,
    holidayId: opts.holidayId ?? null,
  };
}

/**
 * The closure a session cancelled by hand with reason `center_closed` is linked to (#369): one that
 * covers its local day, center-wide or of its branch, the branch's own first. None: no link, and the
 * closure restore never offers the session.
 */
async function closureOfDay(tx: Tx, ctx: PermissionContext, cls: ClassRow, startsAt: Date): Promise<string | undefined> {
  const day = toLocal(startsAt, await tenantTimeZone(tx, ctx.tenantId)).date;
  const [row] = await tx
    .select({ id: holiday.id })
    .from(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), or(isNull(holiday.branchId), eq(holiday.branchId, cls.branchId)), lte(holiday.startDate, day), gte(holiday.endDate, day)))
    .orderBy(sql`${holiday.branchId} nulls last`, asc(holiday.startDate), asc(holiday.id))
    .limit(1);
  return row?.id;
}

/** The `class_session.cancelled` entry. */
export function cancelAuditEntry(w: WriteCtx, cls: { id: string; branchId: string }, session: CancelledSession, changeId: string, opts: CancelOpts): AuditEntry {
  return {
    action: "class_session.cancelled",
    entityType: "class_session",
    entityId: session.id,
    branchId: cls.branchId,
    metadata: {
      classId: cls.id,
      changeId,
      startsAt: iso(session.startsAt),
      endsAt: iso(session.endsAt),
      reasonCode: opts.reasonCode,
      replacementId: opts.replacementId ?? null,
      ...(opts.holidayId ? { holidayId: opts.holidayId } : {}),
    },
    request: w.request,
  };
}

/** Cancels a session: session first, then its log row, then the `class_session.cancelled` entry. */
export async function writeCancel(
  sp: Tx,
  w: WriteCtx,
  cls: { id: string; branchId: string },
  session: CancelledSession,
  opts: CancelOpts,
): Promise<{ version: number; changeId: string }> {
  const { ctx } = w;
  const [row] = await sp
    .update(classSession)
    .set({ status: "cancelled", clashFlaggedAt: null, version: sql`${classSession.version} + 1` })
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, session.id)))
    .returning({ version: classSession.version });
  const changeId = await insertChange(sp, ctx, cancelChangeRow(cls, session, opts));
  await writeAudit(sp, cancelAuditEntry(w, cls, session, changeId, opts));
  return { version: row.version, changeId };
}

type AddedValues = { startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null };
type AddedOpts = {
  kind: "added" | "replacement";
  /** kind `replacement`: the cancel row and the cancelled session it makes up for. */
  replacesChangeId?: string;
  replacesSessionId?: string;
  reasonCode?: ScheduleChangeReasonCode | null;
  reasonNote?: string | null;
  holidayId?: string;
  /** Set when the check found a problem: the session is flagged for manual fixing (#102 AC3). */
  flaggedAt?: Date | null;
  problems?: SessionFlagProblem[];
  id?: string;
};
type AddedSession = { id: string; sequenceNo: number; startsAt: Date; endsAt: Date };

/** The log row of an added session (also written set-based by the closure re-plan, #454). */
export function addedChangeRow(cls: { id: string; branchId: string }, added: AddedSession, v: AddedValues, opts: AddedOpts): Omit<ChangeRow, "tenantId" | "id" | "changedBy" | "changedAt"> {
  return {
    branchId: cls.branchId,
    classId: cls.id,
    classSessionId: added.id,
    kind: opts.kind,
    startsAt: added.startsAt,
    endsAt: added.endsAt,
    roomId: v.roomId,
    teacherId: v.teacherId,
    ...(opts.kind === "replacement" ? { replacesChangeId: opts.replacesChangeId } : { reasonCode: opts.reasonCode ?? null, reasonNote: opts.reasonNote ?? null }),
  };
}

/** The `class_session.added` entry. */
export function addedAuditEntry(w: WriteCtx, cls: { id: string; branchId: string }, added: AddedSession, changeId: string, v: AddedValues, opts: AddedOpts): AuditEntry {
  return {
    action: "class_session.added",
    entityType: "class_session",
    entityId: added.id,
    branchId: cls.branchId,
    metadata: {
      classId: cls.id,
      changeId,
      kind: opts.kind === "replacement" ? "replacement" : "one_off",
      replacesId: opts.kind === "replacement" ? (opts.replacesSessionId ?? null) : null,
      sequenceNo: added.sequenceNo,
      startsAt: iso(added.startsAt),
      endsAt: iso(added.endsAt),
      roomId: v.roomId,
      teacherId: v.teacherId,
      reasonCode: opts.kind === "replacement" ? null : (opts.reasonCode ?? null),
      ...(opts.holidayId ? { holidayId: opts.holidayId } : {}),
      ...(opts.problems ? { flagged: opts.flaggedAt != null, problems: opts.problems } : {}),
    },
    request: w.request,
  };
}

/** Adds a session (a one-off or a replacement) with the next sequence number: session, log row, `class_session.added`. */
export async function writeAddedSession(
  sp: Tx,
  w: WriteCtx,
  cls: ClassRow,
  v: AddedValues,
  opts: AddedOpts,
): Promise<{ id: string; sequenceNo: number; startsAt: Date; endsAt: Date; version: number; changeId: string }> {
  const { ctx } = w;
  const added = await insertSession(sp, ctx, cls, v, { id: opts.id, flaggedAt: opts.flaggedAt ?? null });
  const changeId = await insertChange(sp, ctx, addedChangeRow(cls, added, v, opts));
  await writeAudit(sp, addedAuditEntry(w, cls, added, changeId, v, opts));
  return { ...added, changeId };
}

/** Moves a session: session first, then its log row, then the `class_session.moved` entry. A move clears the flag unless one is passed. */
export async function writeMove(
  sp: Tx,
  w: WriteCtx,
  cls: { id: string; branchId: string },
  session: { id: string; startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null },
  v: { startsAt: Date; endsAt: Date; roomId: string | null; teacherId: string | null; clearSubstitute: boolean },
  opts: { reasonCode: ScheduleChangeReasonCode | null; reasonNote?: string | null; holidayId?: string; flaggedAt?: Date | null; problems?: SessionFlagProblem[] },
): Promise<{ version: number; changeId: string }> {
  const { ctx } = w;
  const fields = (
    [
      ["startsAt", session.startsAt.getTime() !== v.startsAt.getTime()],
      ["endsAt", session.endsAt.getTime() !== v.endsAt.getTime()],
      ["roomId", session.roomId !== v.roomId],
      ["teacherId", session.teacherId !== v.teacherId],
    ] as const
  )
    .filter(([, changed]) => changed)
    .map(([name]) => name);
  const [row] = await sp
    .update(classSession)
    .set({
      status: "moved",
      startsAt: v.startsAt,
      endsAt: v.endsAt,
      roomId: v.roomId,
      teacherId: v.teacherId,
      clashFlaggedAt: opts.flaggedAt ?? null,
      ...(v.clearSubstitute ? { substituteTeacherId: null } : {}),
      version: sql`${classSession.version} + 1`,
    })
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, session.id)))
    .returning({ version: classSession.version });
  const changeId = await insertChange(sp, ctx, {
    branchId: cls.branchId,
    classId: cls.id,
    classSessionId: session.id,
    kind: "moved",
    previousStartsAt: session.startsAt,
    previousEndsAt: session.endsAt,
    previousRoomId: session.roomId,
    previousTeacherId: session.teacherId,
    startsAt: v.startsAt,
    endsAt: v.endsAt,
    roomId: v.roomId,
    teacherId: v.teacherId,
    reasonCode: opts.reasonCode,
    reasonNote: opts.reasonNote ?? null,
  });
  await writeAudit(sp, {
    action: "class_session.moved",
    entityType: "class_session",
    entityId: session.id,
    branchId: cls.branchId,
    metadata: {
      classId: cls.id,
      changeId,
      fields: fields as [string, ...string[]],
      startsAt: iso(v.startsAt),
      endsAt: iso(v.endsAt),
      roomId: v.roomId,
      teacherId: v.teacherId,
      previousStartsAt: iso(session.startsAt),
      previousEndsAt: iso(session.endsAt),
      previousRoomId: session.roomId,
      previousTeacherId: session.teacherId,
      reasonCode: opts.reasonCode,
      ...(opts.holidayId ? { holidayId: opts.holidayId } : {}),
      ...(opts.problems ? { flagged: opts.flaggedAt != null, problems: opts.problems } : {}),
    },
    request: w.request,
  });
  return { version: row.version, changeId };
}

/** Moves a session that is not taught (AC1). */
export async function moveSession(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<SessionChangeSaved>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = moveSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const { tx } = deps;
  const now = deps.now?.() ?? new Date();
  const resolved = await resolveMove(tx, ctx, input, true, now);
  if (!resolved.ok) return resolved;
  const r = resolved.data;
  if (r.action !== "move") throw new Error("unreachable");
  await lockDraftTeachers(tx, ctx, r.draft);
  const gate = await gateClashes(tx, ctx, proposalOf(r.draft), input.clashOverride);
  if (gate.failure) return gate.failure;
  const { cls, session } = r;
  const w = { ctx, request: deps.request };
  // The class row is locked, and bookings take that lock: nobody is added between this read and the write.
  const guestsBefore = await guestsOf(tx, ctx, r);

  try {
    return ok(
      await tx.transaction(async (sp) => {
        const { version, changeId } = await writeMove(sp, w, cls, session, r, { reasonCode: input.reasonCode ?? null, reasonNote: input.reasonNote });
        await relinkClassLessons(sp, cls.id);
        const plannedEndDate = await updatePlannedEnd(sp, ctx, cls.id);
        await auditClashOverride(sp, gate, cls, "session_moved", deps.request);
        const guests = await settleSessionGuests(sp, w, guestsBefore, () => cls.branchId, "session_moved");
        return {
          id: session.id,
          sequenceNo: session.sequenceNo,
          startsAt: iso(r.startsAt),
          endsAt: iso(r.endsAt),
          version,
          changeId,
          status: "moved" as const,
          clashWarnings: gate.warnings,
          plannedEndDate,
          guests,
        };
      }),
    );
  } catch (e) {
    return writeFailure(tx, ctx, e, r.draft);
  }
}

/** Cancels a session that is not taught, with a reason and by default a replacement (AC2). */
export async function cancelSession(
  deps: ClassDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<SessionChangeSaved & { replacement: SessionRef | null }>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = cancelSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const { tx } = deps;
  const resolved = await resolveCancel(tx, ctx, input, true);
  if (!resolved.ok) return resolved;
  const r = resolved.data;
  if (r.action !== "cancel") throw new Error("unreachable");
  await lockDraftTeachers(tx, ctx, r.draft);
  const gate: Gate = r.draft ? await gateClashes(tx, ctx, proposalOf(r.draft), input.clashOverride) : { failure: null, warnings: [], overridden: [], reasonCode: null };
  if (gate.failure) return gate.failure;
  const { cls, session } = r;
  const w = { ctx, request: deps.request };
  // The class row is locked, and bookings take that lock: nobody is added between this read and the write.
  const guestsBefore = await guestsOf(tx, ctx, r);

  try {
    return ok(
      await tx.transaction(async (sp) => {
        const replacementId = r.replacement ? randomUUID() : null;
        const holidayId = input.reasonCode === "center_closed" ? await closureOfDay(sp, ctx, cls, session.startsAt) : undefined;
        const { version, changeId } = await writeCancel(sp, w, cls, session, { reasonCode: input.reasonCode, reasonNote: input.reasonNote, holidayId, replacementId });
        let replacement: SessionRef | null = null;
        if (r.replacement && replacementId) {
          const added = await writeAddedSession(
            sp,
            w,
            cls,
            { ...r.replacement, roomId: cls.roomId, teacherId: cls.teacherId },
            { kind: "replacement", replacesChangeId: changeId, replacesSessionId: session.id, id: replacementId },
          );
          replacement = ref(added);
        }
        await relinkClassLessons(sp, cls.id);
        const plannedEndDate = await updatePlannedEnd(sp, ctx, cls.id);
        if (replacement) await auditClashOverride(sp, gate, cls, "session_added", deps.request);
        const guests = await settleSessionGuests(sp, w, guestsBefore, () => cls.branchId, "session_cancelled");
        return {
          id: session.id,
          sequenceNo: session.sequenceNo,
          startsAt: iso(session.startsAt),
          endsAt: iso(session.endsAt),
          version,
          changeId,
          status: "cancelled" as const,
          clashWarnings: gate.warnings,
          plannedEndDate,
          guests,
          replacement,
        };
      }),
    );
  } catch (e) {
    return writeFailure(tx, ctx, e, r.draft);
  }
}

/** Adds a one-off session with the next sequence number and lesson (AC3). */
export async function addSession(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<SessionChangeSaved>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = addSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const { tx } = deps;
  const resolved = await resolveAdd(tx, ctx, input, true, deps.now?.() ?? new Date());
  if (!resolved.ok) return resolved;
  const r = resolved.data;
  if (r.action !== "add") throw new Error("unreachable");
  await lockDraftTeachers(tx, ctx, r.draft);
  const gate = await gateClashes(tx, ctx, proposalOf(r.draft), input.clashOverride);
  if (gate.failure) return gate.failure;
  const { cls } = r;

  try {
    return ok(
      await tx.transaction(async (sp) => {
        const added = await writeAddedSession(sp, { ctx, request: deps.request }, cls, r, { kind: "added", reasonCode: input.reasonCode ?? null, reasonNote: input.reasonNote });
        const { changeId } = added;
        await relinkClassLessons(sp, cls.id);
        const plannedEndDate = await updatePlannedEnd(sp, ctx, cls.id);
        await auditClashOverride(sp, gate, cls, "session_added", deps.request);
        return { ...ref(added), version: added.version, changeId, status: "scheduled" as const, clashWarnings: gate.warnings, plannedEndDate, guests: [] };
      }),
    );
  } catch (e) {
    return writeFailure(tx, ctx, e, r.draft);
  }
}

// -------------------------------------------------------------------------------------------
// Guests (#399)

/** The one-day guests a move or cancel concerns: none when the session stays on its local day (the bookings stay). */
async function guestsOf(tx: Tx, ctx: PermissionContext, r: Resolved): Promise<SessionGuest[]> {
  if (r.action === "add") return [];
  if (r.action === "move") {
    const timeZone = await tenantTimeZone(tx, ctx.tenantId);
    if (toLocal(r.session.startsAt, timeZone).date === toLocal(r.startsAt, timeZone).date) return [];
  }
  return listSessionGuests(tx, ctx, { sessionIds: [r.session.id] });
}

// -------------------------------------------------------------------------------------------
// Preview and history

/**
 * What saving would find (read only): the clashes of the session the save would create or change,
 * and for a cancel with a replacement, where the replacement would go. The editor calls it, debounced.
 */
export async function previewSessionChange(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<SessionChangePreview>> {
  authorize(ctx, "write", "classes", null, entity());
  const action = (raw as { action?: unknown } | null)?.action;
  let resolved: Result<Resolved>;
  if (action === "move") {
    const p = movePreviewSchema.safeParse(raw);
    if (!p.success) return invalid(p.error);
    resolved = await resolveMove(tx, ctx, p.data, false, now);
  } else if (action === "cancel") {
    const p = cancelPreviewSchema.safeParse(raw);
    if (!p.success) return invalid(p.error);
    resolved = await resolveCancel(tx, ctx, p.data, false);
  } else if (action === "add") {
    const p = addPreviewSchema.safeParse(raw);
    if (!p.success) return invalid(p.error);
    resolved = await resolveAdd(tx, ctx, p.data, false, now);
  } else {
    return fail("validation.invalid");
  }
  if (!resolved.ok) return resolved;
  const r = resolved.data;
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const replacement = r.action === "cancel" && r.replacement ? { startsAt: iso(r.replacement.startsAt), endsAt: iso(r.replacement.endsAt) } : null;
  const guests = await guestsOf(tx, ctx, r);
  if (!r.draft) {
    const s = await getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]);
    return ok({
      clashes: [],
      blocked: false,
      needsOverride: false,
      canOverride: (s["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role),
      travelBufferMinutes: s["schedule.travel_buffer_minutes"],
      replacement,
      timeZone,
      guests,
    });
  }
  return ok({ ...(await checkClashes(tx, ctx, r.draft)), replacement, timeZone, guests });
}

const listQuery = z.strictObject({
  branchIds: z.array(z.uuid()).min(1).max(100),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  classId: z.uuid().optional(),
});

/**
 * The schedule change log of the branches in a period, by `changed_at` then `seq` (the order the rows were
 * written, so a replacement follows its cancellation): for the class detail history and for the parent
 * messages (#139). Needs read access to classes at each branch; row security narrows a teacher to the
 * rows that name them.
 */
export async function listScheduleChanges(tx: Tx, ctx: PermissionContext, q: unknown, opts: { newest?: number } = {}): Promise<ScheduleChangeView[]> {
  const input = listQuery.parse(q);
  for (const b of input.branchIds) authorize(ctx, "read", "classes", b, entity(input.classId));
  const base = tx
    .select()
    .from(scheduleChange)
    .where(
      and(
        eq(scheduleChange.tenantId, ctx.tenantId),
        inArray(scheduleChange.branchId, input.branchIds),
        gte(scheduleChange.changedAt, new Date(input.from)),
        lte(scheduleChange.changedAt, new Date(input.to)),
        input.classId ? eq(scheduleChange.classId, input.classId) : undefined,
      ),
    );
  // Changes of one transaction share changed_at (a cancellation and its replacement): seq keeps their order.
  // With `newest: n` only the n newest rows are read (newest first in SQL), then put back in the oldest-first order.
  const rows = opts.newest
    ? (await base.orderBy(desc(scheduleChange.changedAt), desc(scheduleChange.seq)).limit(opts.newest)).reverse()
    : await base.orderBy(asc(scheduleChange.changedAt), asc(scheduleChange.seq));
  return rows.map((r) => ({
    id: r.id,
    classId: r.classId,
    classSessionId: r.classSessionId,
    kind: r.kind,
    // A `substitute` row (#106) keeps the session's times and room; its "before" is the same session with
    // the previous substitute (teacherId there and in `next`: the substitute before and after, null = none).
    previous:
      r.kind === "substitute" && r.startsAt && r.endsAt
        ? { startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), roomId: r.roomId, teacherId: r.previousTeacherId }
        : r.previousStartsAt && r.previousEndsAt
          ? { startsAt: iso(r.previousStartsAt), endsAt: iso(r.previousEndsAt), roomId: r.previousRoomId, teacherId: r.previousTeacherId }
          : null,
    next: r.startsAt && r.endsAt ? { startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), roomId: r.roomId, teacherId: r.teacherId } : null,
    reasonCode: r.reasonCode,
    reasonNote: r.reasonNote,
    replacesChangeId: r.replacesChangeId,
    changedBy: r.changedBy,
    changedAt: iso(r.changedAt),
    classUpdate: classUpdateOf(r),
  }));
}

/** The `class_update` part of a log row (its CHECK keeps the columns together). */
function classUpdateOf(r: typeof scheduleChange.$inferSelect): ClassUpdateView | null {
  if (r.kind !== "class_update" || !r.previousStartDate || !r.startDate || !r.previousPattern || !r.pattern) return null;
  const slots = (list: ScheduleChangePatternSlot[]) => list.map((s) => ({ weekday: s.weekday, startTime: toHhMm(s.startTime), endTime: toHhMm(s.endTime) }));
  const fields: ClassNoticeField[] = [];
  if (r.previousTeacherId !== r.teacherId) fields.push("teacherId");
  if (r.previousRoomId !== r.roomId) fields.push("roomId");
  if (!samePattern(r.previousPattern, r.pattern)) fields.push("pattern");
  if (r.previousStartDate !== r.startDate) fields.push("startDate");
  return {
    fields,
    previous: { startDate: r.previousStartDate, slots: slots(r.previousPattern), roomId: r.previousRoomId, teacherId: r.previousTeacherId },
    next: { startDate: r.startDate, slots: slots(r.pattern), roomId: r.roomId, teacherId: r.teacherId },
    notified: r.notifyFamilies === true,
    studentCount: r.notifyStudentCount,
  };
}

/** A change of the class history with the room and teacher names resolved (class detail, planners). */
type WithNames = { roomName: string | null; teacherName: string | null };
export type ClassChangeHistoryItem = Omit<ScheduleChangeView, "previous" | "next" | "classUpdate"> & {
  /** Who made the change (the staff user's name; null when unknown or the user no longer exists). */
  changedByName: string | null;
  previous: (ScheduleChangeValues & WithNames) | null;
  next: (ScheduleChangeValues & WithNames) | null;
  classUpdate: (Omit<ClassUpdateView, "previous" | "next"> & { previous: ClassUpdateValues & WithNames; next: ClassUpdateValues & WithNames }) | null;
};

/** The class's schedule change history, newest first (at most CLASS_CHANGE_HISTORY_LIMIT), with names for rooms, teachers and who changed it. */
export async function getClassChangeHistory(tx: Tx, ctx: PermissionContext, classId: string, branchId: string): Promise<ClassChangeHistoryItem[]> {
  const changes = await listScheduleChanges(tx, ctx, { branchIds: [branchId], from: "2000-01-01T00:00:00Z", to: "2999-12-31T00:00:00Z", classId }, { newest: CLASS_CHANGE_HISTORY_LIMIT });
  const userIds = [...new Set(changes.flatMap((c) => (c.changedBy ? [c.changedBy] : [])))];
  const users = userIds.length ? await tx.select({ id: appUser.id, name: appUser.fullName }).from(appUser).where(and(eq(appUser.tenantId, ctx.tenantId), inArray(appUser.id, userIds))) : [];
  const userName = new Map(users.map((u) => [u.id, u.name]));
  type Refs = { roomId: string | null; teacherId: string | null };
  const ids = (pick: (v: Refs) => string | null) => [
    ...new Set(changes.flatMap((c) => [c.previous, c.next, c.classUpdate?.previous ?? null, c.classUpdate?.next ?? null].flatMap((v) => (v && pick(v) ? [pick(v)!] : [])))),
  ];
  const roomIds = ids((v) => v.roomId);
  const teacherIds = ids((v) => v.teacherId);
  const rooms = roomIds.length ? await tx.select({ id: room.id, name: room.name }).from(room).where(and(eq(room.tenantId, ctx.tenantId), inArray(room.id, roomIds))) : [];
  const teachers = teacherIds.length ? await tx.select({ id: teacher.id, name: teacher.fullName }).from(teacher).where(and(eq(teacher.tenantId, ctx.tenantId), inArray(teacher.id, teacherIds))) : [];
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));
  const teacherName = new Map(teachers.map((t) => [t.id, t.name]));
  const names = <T extends Refs>(v: T): T & WithNames => ({
    ...v,
    roomName: v.roomId ? (roomName.get(v.roomId) ?? null) : null,
    teacherName: v.teacherId ? (teacherName.get(v.teacherId) ?? null) : null,
  });
  return changes
    .map((c) => ({
      ...c,
      changedByName: c.changedBy ? (userName.get(c.changedBy) ?? null) : null,
      previous: c.previous && names(c.previous),
      next: c.next && names(c.next),
      classUpdate: c.classUpdate && { ...c.classUpdate, previous: names(c.classUpdate.previous), next: names(c.classUpdate.next) },
    }))
    .reverse();
}
