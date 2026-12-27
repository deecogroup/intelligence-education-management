// Classes (issue #37): create and edit a class with its weekly pattern, teacher, room and size
// limits; the class list. Rules:
// - The owner, branch managers and sales plan classes at their branches (permission map
//   `classes`, defaults row 41; class_plan_* policies check the role again, the branch policy
//   the branch). Accountant, HR and teachers only read; a teacher reads only the classes they
//   are the class teacher of (AC8; RLS lets them read classes they have a session in, too).
// - Branch: one of the user's active branches. Course: active and offered at the branch.
//   Teacher: active, teaches at the branch. Room: active, in the branch. class_guard checks
//   course, teacher and room again when they are set or changed; its refusals answer
//   field errors. A teacher or room the user cannot see (another center, another branch)
//   answers `not_found` (AC7).
// - Slots: end after start, no two slots of the class overlap (AC3, ./pattern.ts). Times are
//   local times in the tenant's time zone (class_pattern.time_zone).
// - Maximum above the room capacity: allowed, with a warning that the room capacity is the
//   effective limit (AC2, defaults row 24: nobody exceeds the room capacity).
// - Status starts `planned`; the user sets `open`, and back to `planned` while no session is
//   taught (AC6). Finished and cancelled are not set here.
// - Start date and pattern change only while no session is taught or has attendance (AC5,
//   defaults row 87); then the sessions are regenerated (#38, ./sessions.ts; refused while the class teacher or room could not be given
//   to new sessions). Name, code, limits, teacher and room change at any time; a new teacher or
//   room applies to future scheduled sessions.
// - A change of the teacher, room, timetable or start date is logged once per save, and the families
//   are told by a message when staff ask for it (#399, ./class-notice.ts). Regenerating undoes the
//   make-up and trial bookings of the replaced sessions; the save names those guests
//   (./session-guests.ts).
// - Class detail (#38 AC6, AC8): the class and its sessions for whoever reads the class (404
//   otherwise; a teacher: own classes, own sessions).
// - No tuition figures anywhere on class screens. Defaults used: rows 24, 41, 86 and 87.
import { and, asc, eq, inArray, isNotNull, isNull, or, gte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  attendance,
  branch,
  CLASS_STATUSES,
  classEnrolment,
  classPattern,
  classSession,
  course,
  courseBranch,
  room,
  schoolClass,
  syllabusLesson,
  teacher,
  teacherBranch,
  tenant,
  type ClassSessionStatus,
  type ClassStatus,
  type Tx,
} from "@/db";
import { checkClashes } from "@/features/clashes/service";
import type { Clash, ClashDraft, ClashKind, ClashReport, ClassClashesDetails, ClassClashPreview } from "@/features/clashes/types";
import { listTeacherChoices } from "@/features/teachers/service";
import type { AuditRequest } from "@/lib/audit";
import { CLASH_OVERRIDE_REASON_CODES, writeAudit, type ClashOverrideReasonCode } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { toLocal } from "./plan";
import { MAX_SLOTS, samePattern, slotProblems, sortSlots, toHhMm, type Slot } from "./pattern";
import { classNoticePreview, logClassUpdate, noticeFields } from "./class-notice";
import { listSessionGuests, settleSessionGuests } from "./session-guests";
import type { SessionGuest } from "./session-guests-types";
import { classSessionHooks, planClassSessions, ScheduleLockedError, scheduleLockingSessionCount, taughtSessionCount, type ClassSessionHooks } from "./sessions";

/** Largest class maximum accepted (class.max_students is a smallint; rooms hold at most 500). */
export const MAX_CLASS_SIZE = 500;

export type ClassView = {
  id: string;
  branchId: string;
  courseId: string;
  courseName: string;
  code: string;
  name: string;
  teacherId: string | null;
  teacherName: string | null;
  roomId: string | null;
  roomName: string | null;
  roomCapacity: number | null;
  startDate: string;
  /** Set by session generation (#38); null until then (AC4). */
  plannedEndDate: string | null;
  maxStudents: number;
  minStudents: number | null;
  status: ClassStatus;
  version: number;
  /** Weekly slots by weekday and start, times `HH:mm` local. */
  slots: Slot[];
  /** Students on the roster who have not left by today (future joiners included). */
  studentCount: number;
  /** Sessions a closure re-plan flagged for manual fixing and that are still live (#102). */
  flaggedSessionCount: number;
  /** A session is taught: start date and pattern are locked, status cannot go back to planned. */
  hasTaughtSessions: boolean;
  /** Planned and without a single session yet (#145): "schedule later"; teacher and room may be missing. */
  unscheduled: boolean;
  /** Whether this user may edit the class. */
  canEdit: boolean;
};

export type ClassFormOptions = {
  branchId: string;
  courses: { id: string; name: string }[];
  teachers: { id: string; fullName: string }[];
  rooms: { id: string; name: string; capacity: number }[];
};

const text = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().min(1).max(max));
const wholeNumber = (max: number) =>
  z.union([z.string().regex(/^\s*\d+\s*$/).transform(Number), z.number()]).pipe(z.number().int().min(1).max(max));
const optionalWholeNumber = (max: number) =>
  z
    .union([z.literal(""), z.null(), z.undefined(), z.string().regex(/^\s*\d+\s*$/).transform(Number), z.number()])
    .transform((v) => (v === "" || v === undefined ? null : v))
    .pipe(z.number().int().min(1).max(max).nullable());
/** A teacher or room id, or "" / null / absent for none (a class scheduled later, #145). */
const optionalId = z
  .union([z.uuid(), z.literal(""), z.null(), z.undefined()])
  .transform((v) => (v === "" || v === undefined ? null : v));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const slotSchema = z.strictObject({
  weekday: z.coerce.number().int().min(1).max(7),
  startTime: time,
  endTime: time,
});

const common = {
  code: text(30),
  name: text(120),
  startDate: z.iso.date(),
  slots: z.array(slotSchema).min(1).max(MAX_SLOTS),
  teacherId: optionalId,
  roomId: optionalId,
  maxStudents: wholeNumber(MAX_CLASS_SIZE),
  minStudents: optionalWholeNumber(MAX_CLASS_SIZE),
};

/** Issue #100 AC4: the reason an owner or branch manager saves despite teacher or student clashes. */
const clashOverride = z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish();

export const classInputSchema = z.strictObject({
  branchId: z.uuid(),
  courseId: z.uuid(),
  ...common,
  /** Plan the class without sessions: teacher and room may be left out, nothing is checked or generated (#145). */
  scheduleLater: z.boolean().default(false),
  clashOverride,
}).superRefine((v, ctx) => {
  // Teacher and room may be left out only when the class is scheduled later (#145).
  if (v.scheduleLater) return;
  if (v.teacherId === null) ctx.addIssue({ code: "custom", path: ["teacherId"], message: "required" });
  if (v.roomId === null) ctx.addIssue({ code: "custom", path: ["roomId"], message: "required" });
});
export type ClassInput = z.input<typeof classInputSchema>;

export const classUpdateSchema = z.strictObject({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  status: z.enum(CLASS_STATUSES),
  ...common,
  clashOverride,
  /**
   * #399: tell the families about a change of teacher, room, timetable or start date. The form sends
   * what the box shows (its default: `notice.defaultOn` of the preview); absent = nobody is told.
   * Ignored when nothing of that changed or no message can go out.
   */
  notifyFamilies: z.boolean().default(false),
});
export type ClassUpdateInput = z.input<typeof classUpdateSchema>;

/** Field errors of a zod failure: `slots.<i>` for a slot, else the top-level field. */
export const fieldErrors = (error: z.ZodError) =>
  Object.fromEntries(
    error.issues.map((i) => [
      i.path[0] === "slots" && typeof i.path[1] === "number" ? `slots.${i.path[1]}` : String(i.path[0] ?? "form"),
      "validation.invalid" as const,
    ]),
  );

/** AC3 and the minimum: errors that block saving, or null. */
function planProblems(input: { slots: Slot[]; maxStudents: number; minStudents: number | null }) {
  const fields: Record<string, ErrorCode> = {};
  for (const p of slotProblems(input.slots)) fields[`slots.${p.index}`] = p.code;
  if (input.minStudents !== null && input.minStudents > input.maxStudents) fields.minStudents = "classes.min_over_max";
  const codes = Object.values(fields);
  if (codes.length === 0) return null;
  // The first slot problem names the whole refusal (shown above the form).
  return fail(codes.find((c) => c !== "classes.min_over_max") ?? codes[0], { fields });
}

type PgError = { code?: string; constraint_name?: string; message?: string };
export const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** class_guard's refusals and the keys this service can meet, as field errors (others rethrow). */
export function guardFailure(e: unknown): Result<never> | null {
  const c = pgError(e);
  if (c.code === "23514") {
    const byMessage: [string, string, ErrorCode][] = [
      ["the course is not offered at this branch", "courseId", "classes.course_not_offered"],
      ["the course is not active", "courseId", "classes.course_retired"],
      ["the teacher does not teach at this branch", "teacherId", "classes.teacher_not_at_branch"],
      ["the teacher is not active", "teacherId", "classes.teacher_inactive"],
      ["the room is not active", "roomId", "classes.room_inactive"],
    ];
    const hit = byMessage.find(([m]) => c.message === m);
    if (hit) return fail(hit[2], { fields: { [hit[1]]: hit[2] } });
  }
  // 0086: a session of this class would overlap another session or a room booking in the room.
  if (c.code === "23P01" && c.constraint_name === "room_double_booking") {
    return fail("classes.room_double_booked", { fields: { roomId: "classes.room_double_booked" } });
  }
  if (c.code === "23505" && c.constraint_name === "class_tenant_branch_code_key") {
    return fail("classes.code_taken", { fields: { code: "classes.code_taken" } });
  }
  // A reference the caller could not see was checked first; the key is the backstop.
  if (c.code === "23503" && ["class_course_fk", "class_teacher_fk", "class_room_fk"].includes(c.constraint_name ?? "")) {
    return fail("not_found");
  }
  return null;
}

const entity = (id?: string) => ({ entity: { type: "class" as const, id } });

/** The tenant's time zone (patterns are local times there). */
export async function tenantTimeZone(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  return row?.tz ?? "Asia/Ho_Chi_Minh";
}

/**
 * Classes of `branchIds` (the branch switcher's scope, a subset of the user's branches), by
 * branch, status and code. A teacher gets only the classes they are the class teacher of.
 */
export async function listClasses(
  tx: Tx,
  ctx: PermissionContext,
  branchIds: readonly string[],
  filter: { classId?: string } = {},
): Promise<ClassView[]> {
  authorize(ctx, "read", "classes", null, entity());
  const ids = branchIds.filter((b) => can(ctx, "read", "classes", b));
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      c: schoolClass,
      courseName: course.name,
      teacherName: teacher.fullName,
      roomName: room.name,
      roomCapacity: room.capacity,
      hasSessions: sql<boolean>`exists (select 1 from ${classSession} s where s.tenant_id = ${schoolClass.tenantId} and s.class_id = ${schoolClass.id})`,
    })
    .from(schoolClass)
    .innerJoin(course, and(eq(course.tenantId, schoolClass.tenantId), eq(course.id, schoolClass.courseId)))
    .leftJoin(teacher, and(eq(teacher.tenantId, schoolClass.tenantId), eq(teacher.id, schoolClass.teacherId)))
    .leftJoin(room, and(eq(room.tenantId, schoolClass.tenantId), eq(room.id, schoolClass.roomId)))
    .where(
      and(
        eq(schoolClass.tenantId, ctx.tenantId),
        inArray(schoolClass.branchId, ids),
        filter.classId ? eq(schoolClass.id, filter.classId) : undefined,
        // AC8: a teacher's own classes only (NULL for a login without an active profile: none).
        ctx.role === "teacher" ? sql`${schoolClass.teacherId} = app_current_teacher_id()` : undefined,
      ),
    )
    .orderBy(asc(schoolClass.branchId), asc(schoolClass.code));
  if (rows.length === 0) return [];
  const classIds = rows.map((r) => r.c.id);
  const [patterns, counts, taught, flagged] = await Promise.all([
    tx
      .select({ classId: classPattern.classId, weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime })
      .from(classPattern)
      .where(and(eq(classPattern.tenantId, ctx.tenantId), inArray(classPattern.classId, classIds))),
    studentCounts(tx, ctx, classIds),
    tx
      .selectDistinct({ classId: classSession.classId })
      .from(classSession)
      .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.classId, classIds), eq(classSession.status, "taught"))),
    tx
      .select({ classId: classSession.classId, n: sql<number>`count(*)::int` })
      .from(classSession)
      .where(
        and(
          eq(classSession.tenantId, ctx.tenantId),
          inArray(classSession.classId, classIds),
          isNotNull(classSession.clashFlaggedAt),
          inArray(classSession.status, ["scheduled", "moved"]),
        ),
      )
      .groupBy(classSession.classId),
  ]);
  const flaggedOf = new Map(flagged.map((f) => [f.classId, f.n]));
  const slotsOf = new Map<string, Slot[]>();
  for (const p of patterns) {
    slotsOf.set(p.classId, [...(slotsOf.get(p.classId) ?? []), { weekday: p.weekday, startTime: toHhMm(p.startTime), endTime: toHhMm(p.endTime) }]);
  }
  const taughtIds = new Set(taught.map((t) => t.classId));
  return rows.map(({ c, ...r }) => ({
    id: c.id,
    branchId: c.branchId,
    courseId: c.courseId,
    courseName: r.courseName,
    code: c.code,
    name: c.name,
    teacherId: c.teacherId,
    teacherName: r.teacherName,
    roomId: c.roomId,
    roomName: r.roomName,
    roomCapacity: r.roomCapacity,
    startDate: c.startDate,
    plannedEndDate: c.plannedEndDate,
    maxStudents: c.maxStudents,
    minStudents: c.minStudents,
    status: c.status,
    version: c.version,
    slots: sortSlots(slotsOf.get(c.id) ?? []),
    studentCount: counts.get(c.id) ?? 0,
    flaggedSessionCount: flaggedOf.get(c.id) ?? 0,
    hasTaughtSessions: taughtIds.has(c.id),
    unscheduled: c.status === "planned" && !r.hasSessions,
    canEdit: can(ctx, "write", "classes", c.branchId),
  }));
}

/**
 * Roster sizes: rows not left by today (tenant time zone), future joiners included. Teachers
 * read no roster rows (RLS), so theirs come from app_class_roster (names stay in the database).
 */
async function studentCounts(tx: Tx, ctx: PermissionContext, classIds: string[]): Promise<Map<string, number>> {
  if (ctx.role === "teacher") {
    const rows = (await tx.execute(sql`select c.id::text as id, (select count(*)::int from app_class_roster(c.id, null)) as n
      from (values ${sql.join(
        classIds.map((id) => sql`(${id}::uuid)`),
        sql`, `,
      )}) as c(id)`)) as unknown as { id: string; n: number }[];
    return new Map(rows.map((r) => [r.id, r.n]));
  }
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId));
  const rows = await tx
    .select({ classId: classEnrolment.classId, n: sql<number>`count(*)::int` })
    .from(classEnrolment)
    .where(
      and(
        eq(classEnrolment.tenantId, ctx.tenantId),
        inArray(classEnrolment.classId, classIds),
        or(isNull(classEnrolment.leftOn), gte(classEnrolment.leftOn, today)),
      ),
    )
    .groupBy(classEnrolment.classId);
  return new Map(rows.map((r) => [r.classId, r.n]));
}

/**
 * What the class form offers at each branch of `branchIds` where the user plans classes and
 * which is active: active courses offered there, active teachers teaching there, active rooms.
 */
export async function listClassFormOptions(tx: Tx, ctx: PermissionContext, branchIds: readonly string[]): Promise<ClassFormOptions[]> {
  const ids = branchIds.filter((b) => can(ctx, "write", "classes", b));
  if (ids.length === 0) return [];
  const active = await tx
    .select({ id: branch.id })
    .from(branch)
    .where(and(eq(branch.tenantId, ctx.tenantId), inArray(branch.id, ids), eq(branch.status, "active")));
  const usable = ids.filter((b) => active.some((a) => a.id === b));
  if (usable.length === 0) return [];
  const [courses, teachers, rooms] = await Promise.all([
    tx
      .select({ branchId: courseBranch.branchId, id: course.id, name: course.name })
      .from(courseBranch)
      .innerJoin(course, and(eq(course.tenantId, courseBranch.tenantId), eq(course.id, courseBranch.courseId)))
      .where(and(eq(courseBranch.tenantId, ctx.tenantId), inArray(courseBranch.branchId, usable), eq(course.status, "active")))
      .orderBy(asc(course.name)),
    Promise.all(usable.map(async (b) => (await listTeacherChoices(tx, ctx, b)).map((t) => ({ branchId: b, id: t.id, fullName: t.fullName })))).then((x) =>
      x.flat(),
    ),
    tx
      .select({ branchId: room.branchId, id: room.id, name: room.name, capacity: room.capacity })
      .from(room)
      .where(and(eq(room.tenantId, ctx.tenantId), inArray(room.branchId, usable), eq(room.isActive, true)))
      .orderBy(asc(room.name)),
  ]);
  return usable.map((b) => ({
    branchId: b,
    courses: courses.filter((c) => c.branchId === b).map(({ id, name }) => ({ id, name })),
    teachers: teachers.filter((t) => t.branchId === b).map(({ id, fullName }) => ({ id, fullName })),
    rooms: rooms.filter((r) => r.branchId === b).map(({ id, name, capacity }) => ({ id, name, capacity })),
  }));
}

export type ClassDeps = {
  tx: Tx;
  request?: AuditRequest;
  /** Session generation and carrying a new teacher or room (./sessions.ts); replaced in tests. */
  sessions?: ClassSessionHooks;
  now?: () => Date;
};

export type ClassSaved = {
  id: string;
  /** AC2: the maximum is above the room capacity, which is the effective limit. */
  overRoomCapacity: boolean;
  /** The `warning` clashes of the save (a teacher's day off, a closed day, ...): shown, never blocking (#100). */
  clashWarnings: Clash[];
  /** #399: one-day guests whose bookings the timetable or start-date change undid; staff call them. Empty otherwise. */
  guests: SessionGuest[];
  /** #399: whether the families will be told; null when nothing they are told about changed (and for a new class). */
  familiesNotified: boolean | null;
};

/** The teacher (any branch of the center; RLS: tenant) and the room (in `branchId`, RLS: user's branches), or not found. */
export async function references(tx: Tx, ctx: PermissionContext, branchId: string, teacherId: string | null, roomId: string | null) {
  const [t] = teacherId
    ? await tx.select({ id: teacher.id }).from(teacher).where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, teacherId)))
    : [null];
  const [r] = roomId
    ? await tx
        .select({ id: room.id, capacity: room.capacity })
        .from(room)
        .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, roomId), eq(room.branchId, branchId)))
    : [null];
  if ((teacherId && !t) || (roomId && !r)) return null;
  return { roomCapacity: r?.capacity ?? null };
}

/** Whether new sessions may be given this teacher and room (class_session_guard's checks), else the field error. */
export async function sessionReadiness(tx: Tx, ctx: PermissionContext, branchId: string, teacherId: string, roomId: string): Promise<Result<never> | null> {
  const [t] = await tx
    .select({ active: teacher.isActive, atBranch: teacherBranch.branchId })
    .from(teacher)
    .leftJoin(
      teacherBranch,
      and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id), eq(teacherBranch.branchId, branchId)),
    )
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, teacherId)));
  if (t && !t.atBranch) return fail("classes.teacher_not_at_branch", { fields: { teacherId: "classes.teacher_not_at_branch" } });
  if (t && !t.active) return fail("classes.teacher_inactive", { fields: { teacherId: "classes.teacher_inactive" } });
  const [r] = await tx.select({ active: room.isActive }).from(room).where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, roomId)));
  if (r && !r.active) return fail("classes.room_inactive", { fields: { roomId: "classes.room_inactive" } });
  return null;
}

const patternRows = (ctx: PermissionContext, c: { id: string; branchId: string }, slots: Slot[], timeZone: string) =>
  sortSlots(slots).map((s) => ({
    tenantId: ctx.tenantId,
    branchId: c.branchId,
    classId: c.id,
    weekday: s.weekday,
    startTime: s.startTime,
    endTime: s.endTime,
    timeZone,
  }));

// -------------------------------------------------------------------------------------------
// Clashes (issue #100). The save runs `checkClashes` before it writes, on the sessions it will
// create or change; the form's preview runs the same code, read only.

/** What a save with the given changes puts to the check (the architect's table, issue #100). */
type EditFlags = { schedule: boolean; teacher: boolean; room: boolean; max: boolean };
export type Proposal = { draft: ClashDraft; plannedEndDate: string | null } | null;

export async function createProposal(
  tx: Tx,
  ctx: PermissionContext,
  // `classId`: the opening of an unscheduled class (#145), whose roster is checked too (#395).
  input: { classId?: string; branchId: string; courseId: string; startDate: string; slots: Slot[]; teacherId: string; roomId: string; maxStudents: number | null; priorSessionCount?: number; sessionsFrom?: string | null },
): Promise<Proposal> {
  const plan = await planClassSessions(tx, ctx, input);
  if (plan.sessions.length === 0) return null;
  return { draft: { branchId: input.branchId, classId: input.classId, sessions: plan.sessions, maxStudents: input.maxStudents }, plannedEndDate: plan.plannedEndDate };
}

async function editProposal(
  tx: Tx,
  ctx: PermissionContext,
  current: { id: string; branchId: string; courseId: string; teacherId: string | null; roomId: string | null; plannedEndDate: string | null },
  input: { startDate: string; slots: Slot[]; teacherId: string; roomId: string; maxStudents: number | null },
  flags: EditFlags,
  now: Date,
): Promise<Proposal> {
  if (flags.schedule) {
    // Regeneration replaces the untaught sessions: the plan it would create (after the kept ones).
    const plan = await planClassSessions(tx, ctx, { classId: current.id, branchId: current.branchId, courseId: current.courseId, ...input });
    if (plan.sessions.length === 0) return null;
    return {
      draft: { branchId: current.branchId, classId: current.id, sessions: plan.sessions, maxStudents: input.maxStudents, roomUnchanged: !flags.room },
      plannedEndDate: plan.plannedEndDate,
    };
  }
  if (!flags.teacher && !flags.room && !flags.max) return null;
  // Teacher or room only: the future scheduled sessions carryTeacherAndRoom would change, with the
  // new values; a maximum change looks at every future session that is not cancelled.
  const rows = await tx
    .select({
      id: classSession.id,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      status: classSession.status,
      teacherId: classSession.teacherId,
      substituteTeacherId: classSession.substituteTeacherId,
      roomId: classSession.roomId,
    })
    .from(classSession)
    .where(
      and(
        eq(classSession.tenantId, ctx.tenantId),
        eq(classSession.classId, current.id),
        gte(classSession.startsAt, now),
        sql`${classSession.status} <> 'cancelled'`,
      ),
    )
    .orderBy(asc(classSession.startsAt));
  const sessions = rows.flatMap((r) => {
    const carried = r.status === "scheduled";
    const teacherMoves = flags.teacher && carried && r.teacherId === current.teacherId;
    const roomMoves = flags.room && carried && r.roomId === current.roomId;
    if (!flags.max && !teacherMoves && !roomMoves) return [];
    return [
      {
        key: r.id,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        // Whoever is teaching it (a substitute stays); null when the teacher does not change.
        teacherId: teacherMoves ? (r.substituteTeacherId && r.substituteTeacherId !== input.teacherId ? null : input.teacherId) : null,
        roomId: roomMoves ? input.roomId : r.roomId,
      },
    ];
  });
  if (sessions.length === 0) return null;
  const kinds = new Set<ClashKind>();
  if (flags.teacher) ["teacher", "teacher_unavailable"].forEach((k) => kinds.add(k as ClashKind));
  if (flags.room) ["room", "capacity"].forEach((k) => kinds.add(k as ClashKind));
  if (flags.max) kinds.add("capacity");
  return {
    draft: { branchId: current.branchId, classId: current.id, sessions, maxStudents: input.maxStudents, roomUnchanged: !flags.room, kinds: [...kinds] },
    plannedEndDate: current.plannedEndDate,
  };
}

export type Gate = { failure: Result<never> | null; warnings: Clash[]; overridden: Clash[]; reasonCode: ClashOverrideReasonCode | null };

/**
 * Serialises assignments of one teacher (substitute saves and class-teacher saves share the key),
 * so two managers giving one free teacher two overlapping lessons run one after the other.
 * Taken after the class and session rows are locked, before the clash check.
 */
export async function lockTeacherAssignment(tx: Tx, tenantId: string, teacherId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`substitute:${tenantId}:${teacherId.toLowerCase()}`}, 0))`);
}

/** Runs the check and applies the table of the contract: blocked, override needed, not allowed, or fine. */
export async function gateClashes(
  tx: Tx,
  ctx: PermissionContext,
  proposal: Proposal,
  override: { reasonCode: ClashOverrideReasonCode } | null | undefined,
): Promise<Gate> {
  if (!proposal) return { failure: null, warnings: [], overridden: [], reasonCode: null };
  const report = await checkClashes(tx, ctx, proposal.draft);
  if (report.blocked || (report.needsOverride && !override)) {
    const details: ClassClashesDetails = { clashes: report.clashes, canOverride: report.canOverride, timeZone: await tenantTimeZone(tx, ctx.tenantId) };
    return { failure: fail("classes.clashes", { details }), warnings: [], overridden: [], reasonCode: null };
  }
  if (report.needsOverride && !report.canOverride) {
    return {
      failure: fail("classes.clash_override_not_allowed", { fields: { clashOverride: "classes.clash_override_not_allowed" } }),
      warnings: [],
      overridden: [],
      reasonCode: null,
    };
  }
  return {
    failure: null,
    warnings: report.clashes.filter((c) => c.severity === "warning"),
    overridden: report.needsOverride ? report.clashes.filter((c) => c.severity === "override") : [],
    reasonCode: report.needsOverride ? (override?.reasonCode ?? null) : null,
  };
}

/** `class.clash_overridden`, in the save's savepoint, after the class entry (ids, codes, counts, instants only). */
export async function auditClashOverride(
  sp: Tx,
  gate: Gate,
  c: { id: string; branchId: string },
  via: "class_created" | "class_updated" | "session_moved" | "session_added" | "substitute_assigned" | "session_flag_cleared" | "student_moved" | "roster_added" | "opening_confirmed" | "next_level_confirmed",
  request: AuditRequest | undefined,
) {
  if (gate.overridden.length === 0 || !gate.reasonCode) return;
  const starts = gate.overridden.map((x) => x.startsAt).sort();
  const teacherIds = [...new Set(gate.overridden.flatMap((x) => (x.kind === "teacher" ? [x.teacherId] : [])))].slice(0, 50);
  const studentIds = [...new Set(gate.overridden.flatMap((x) => (x.kind === "student" ? [x.studentId] : [])))].slice(0, 500);
  await writeAudit(sp, {
    action: "class.clash_overridden",
    entityType: "class",
    entityId: c.id,
    branchId: c.branchId,
    metadata: {
      reasonCode: gate.reasonCode,
      via,
      kinds: [...(teacherIds.length > 0 ? ["teacher" as const] : []), ...(studentIds.length > 0 ? ["student" as const] : [])],
      clashCount: gate.overridden.length,
      teacherIds,
      studentIds,
      firstStartsAt: starts[0],
      lastStartsAt: starts[starts.length - 1],
    },
    request,
  });
}

/** A concurrent writer took the room between the check and the write (23P01): name what is in the way now. */
export async function roomTakenFailure(tx: Tx, ctx: PermissionContext, proposal: Proposal): Promise<Result<never>> {
  let clashes: Clash[] = [];
  if (proposal) {
    try {
      clashes = (await checkClashes(tx, ctx, { ...proposal.draft, kinds: ["room"] })).clashes;
    } catch {
      clashes = [];
    }
  }
  return fail("classes.room_double_booked", { fields: { roomId: "classes.room_double_booked" }, details: { clashes } });
}

export const isRoomTaken = (e: unknown) => {
  const c = pgError(e);
  return c.code === "23P01" && c.constraint_name === "room_double_booking";
};

/** Creates a class with its weekly pattern at one of the user's branches (AC1-AC3, AC6). */
export async function createClass(
  deps: ClassDeps,
  ctx: PermissionContext,
  raw: unknown,
  /** Internal, never from a client: the class this one continues as its next level (#146, class.preceding_class_id; set on insert only). */
  internal: {
    precedingClassId?: string;
    /** The classes import that creates this row (#177, class.import_job_id; INSERT only, labelled by the job's own commit). */
    importJobId?: string;
    /** A class imported while running: the first day the system plans, and the lessons held before it (#177, ADR 0022 section 5). */
    sessionsFrom?: string;
    priorSessionCount?: number;
  } = {},
): Promise<Result<ClassSaved>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = classInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  authorize(ctx, "write", "classes", input.branchId, entity());
  const problems = planProblems(input);
  if (problems) return problems;
  const { tx } = deps;

  const [b] = await tx
    .select({ status: branch.status })
    .from(branch)
    .where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.id, input.branchId)));
  if (b?.status !== "active") return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
  const [c] = await tx.select({ id: course.id }).from(course).where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, input.courseId)));
  if (!c) return fail("not_found");
  const refs = await references(tx, ctx, input.branchId, input.teacherId, input.roomId);
  if (!refs) return fail("not_found");
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);

  // Issue #100: teacher, room and closed-day clashes of every planned session, before anything is
  // written. Scheduled later (#145): no session is planned, so nothing is checked.
  if (input.teacherId !== null && !input.scheduleLater) await lockTeacherAssignment(tx, ctx.tenantId, input.teacherId);
  const proposal =
    input.scheduleLater || input.teacherId === null || input.roomId === null
      ? null
      : await createProposal(tx, ctx, {
          ...input,
          teacherId: input.teacherId,
          roomId: input.roomId,
          priorSessionCount: internal.priorSessionCount ?? 0,
          sessionsFrom: internal.sessionsFrom ?? null,
        });
  const gate = await gateClashes(tx, ctx, proposal, input.clashOverride);
  if (gate.failure) return gate.failure;
  // A class that already runs (imported with its start date today or earlier) is open at once (#177).
  const status: ClassStatus =
    internal.importJobId && !input.scheduleLater && input.startDate <= toLocal((deps.now ?? (() => new Date()))(), timeZone).date ? "open" : "planned";

  let id: string;
  try {
    // A savepoint, so a refusal of class_guard or a duplicate code answers a field error.
    id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(schoolClass)
        .values({
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          courseId: input.courseId,
          code: input.code,
          name: input.name,
          teacherId: input.teacherId,
          roomId: input.roomId,
          startDate: input.startDate,
          maxStudents: input.maxStudents,
          minStudents: input.minStudents,
          precedingClassId: internal.precedingClassId ?? null,
          status,
          ...(internal.importJobId
            ? { importJobId: internal.importJobId, sessionsFrom: internal.sessionsFrom ?? null, priorSessionCount: internal.priorSessionCount ?? 0 }
            : {}),
        })
        .returning({ id: schoolClass.id });
      await sp.insert(classPattern).values(patternRows(ctx, { id: row.id, branchId: input.branchId }, input.slots, timeZone));
      await writeAudit(sp, {
        action: "class.created",
        entityType: "class",
        entityId: row.id,
        branchId: input.branchId,
        metadata: {
          courseId: input.courseId,
          teacherId: input.teacherId,
          roomId: input.roomId,
          startDate: input.startDate,
          maxSize: input.maxStudents,
          minToOpen: input.minStudents,
          slots: input.slots.length,
          scheduleLater: input.scheduleLater,
        },
        request: deps.request,
      });
      await auditClashOverride(sp, gate, { id: row.id, branchId: input.branchId }, internal.precedingClassId ? "next_level_confirmed" : "class_created", deps.request);
      // #38 AC1-AC3: the sessions and the planned end date, in the same transaction (audited after the class).
      // Scheduled later (#145): none; "Xác nhận mở lớp" generates them.
      if (!input.scheduleLater) await (deps.sessions ?? classSessionHooks).regenerate(sp, ctx, { classId: row.id, reason: "created", request: deps.request });
      return row.id;
    });
  } catch (e) {
    if (isRoomTaken(e)) return roomTakenFailure(tx, ctx, proposal);
    const known = guardFailure(e);
    if (known) return known;
    throw e;
  }
  return ok({ id, overRoomCapacity: refs.roomCapacity !== null && input.maxStudents > refs.roomCapacity, clashWarnings: gate.warnings, guests: [], familiesNotified: null });
}

/** Whether the class has any session row (as far as the caller can read them: planners read the whole branch). */
export async function hasSessions(tx: Tx, ctx: PermissionContext, classId: string): Promise<boolean> {
  const [row] = await tx
    .select({ one: sql<number>`1` })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId)))
    .limit(1);
  return row !== undefined;
}

/** Whether a session still to come (not cancelled) exists: the only case where a class notice can name a lesson (#399). */
export async function hasComingSessions(tx: Tx, ctx: PermissionContext, classId: string, now: Date): Promise<boolean> {
  const [row] = await tx
    .select({ one: sql<number>`1` })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId), gte(classSession.startsAt, now), ne(classSession.status, "cancelled")))
    .limit(1);
  return row !== undefined;
}

type UpdateField = "name" | "code" | "teacherId" | "roomId" | "startDate" | "maxSize" | "minToOpen" | "status" | "pattern";

/**
 * Edits a class (optimistic: `version` must match; the row is locked for the save, so session
 * generation in the same transaction sees the final class). See the header for what may change.
 */
export async function updateClass(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ClassSaved>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = classUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;

  const [current] = await tx
    .select()
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, input.id)))
    .for("update");
  // RLS: a class of a branch the user does not have does not exist for them.
  if (!current) return fail("not_found");
  authorize(ctx, "write", "classes", current.branchId, entity(current.id));
  if (current.version !== input.version) return fail("conflict.stale");
  const problems = planProblems(input);
  if (problems) return problems;

  const currentSlots = (
    await tx
      .select({ weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime })
      .from(classPattern)
      .where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, current.id)))
  ).map((s) => ({ weekday: s.weekday, startTime: toHhMm(s.startTime), endTime: toHhMm(s.endTime) }));

  // #145: a planned class without a session yet is "unscheduled": no teacher or room is required,
  // nothing is generated or checked, and it cannot be opened here ("Xác nhận mở lớp" does that).
  const unscheduled = current.status === "planned" && !(await hasSessions(tx, ctx, current.id));
  if (!unscheduled && (input.teacherId === null || input.roomId === null)) {
    return fail("validation.invalid", {
      fields: { ...(input.teacherId === null ? { teacherId: "validation.invalid" as const } : {}), ...(input.roomId === null ? { roomId: "validation.invalid" as const } : {}) },
    });
  }
  if (unscheduled && input.status === "open") return fail("validation.invalid", { fields: { status: "validation.invalid" } });

  const changed: UpdateField[] = [];
  if (input.name !== current.name) changed.push("name");
  if (input.code !== current.code) changed.push("code");
  if (input.teacherId !== current.teacherId) changed.push("teacherId");
  if (input.roomId !== current.roomId) changed.push("roomId");
  if (input.startDate !== current.startDate) changed.push("startDate");
  if (input.maxStudents !== current.maxStudents) changed.push("maxSize");
  if (input.minStudents !== current.minStudents) changed.push("minToOpen");
  if (input.status !== current.status) changed.push("status");
  const patternChanged = !samePattern(input.slots, currentSlots);
  if (patternChanged) changed.push("pattern");

  const scheduleChanged = !unscheduled && (patternChanged || changed.includes("startDate"));
  const taught = changed.includes("status") ? await taughtSessionCount(tx, ctx, current.id) : 0;
  const scheduleLocked = () => {
    const fields: Record<string, ErrorCode> = {};
    if (changed.includes("startDate")) fields.startDate = "classes.schedule_locked";
    if (patternChanged) fields.slots = "classes.schedule_locked";
    return fail("classes.schedule_locked", { fields });
  };
  // AC5: once a session is taught or has attendance, the start date and pattern stay (one-off
  // moves: week 3). Attendance rows also keep their session from being deleted.
  if (scheduleChanged && (await scheduleLockingSessionCount(tx, ctx, current.id)) > 0) return scheduleLocked();
  // AC6: planned <-> open only; back to planned only while nothing is taught.
  if (changed.includes("status")) {
    const move = `${current.status}>${input.status}`;
    if (move !== "planned>open" && move !== "open>planned") {
      return fail("validation.invalid", { fields: { status: "validation.invalid" } });
    }
    if (move === "open>planned" && taught > 0) return fail("classes.status_locked", { fields: { status: "classes.status_locked" } });
  }
  const refs = await references(tx, ctx, current.branchId, input.teacherId, input.roomId);
  if (!refs) return fail("not_found");
  const overRoomCapacity = refs.roomCapacity !== null && input.maxStudents > refs.roomCapacity;
  if (changed.length === 0) return ok({ id: current.id, overRoomCapacity, clashWarnings: [], guests: [], familiesNotified: null });
  // New sessions are given the class's teacher and room, which class_session_guard checks even
  // when the class keeps them (class_guard checks only changed ones): refuse before writing.
  if (scheduleChanged && input.teacherId !== null && input.roomId !== null) {
    const notReady = await sessionReadiness(tx, ctx, current.branchId, input.teacherId, input.roomId);
    if (notReady) return notReady;
  }

  const now = deps.now?.() ?? new Date();
  if (!unscheduled && input.teacherId !== null) await lockTeacherAssignment(tx, ctx.tenantId, input.teacherId);
  const proposal =
    unscheduled || input.teacherId === null || input.roomId === null
      ? null
      : await editProposal(
          tx,
          ctx,
          current,
          { ...input, teacherId: input.teacherId, roomId: input.roomId },
          { schedule: scheduleChanged, teacher: changed.includes("teacherId"), room: changed.includes("roomId"), max: changed.includes("maxSize") },
          now,
        );
  const gate = await gateClashes(tx, ctx, proposal, input.clashOverride);
  if (gate.failure) return gate.failure;
  // The class row is locked, and bookings take that lock: nobody is added between this read and the write.
  const guestsBefore = scheduleChanged ? await listSessionGuests(tx, ctx, { classId: current.id }) : [];
  const tellable = noticeFields(changed);
  let guests: SessionGuest[] = [];
  let familiesNotified: boolean | null = null;

  try {
    await tx.transaction(async (sp) => {
      const updated = await sp
        .update(schoolClass)
        .set({
          name: input.name,
          code: input.code,
          teacherId: input.teacherId,
          roomId: input.roomId,
          startDate: input.startDate,
          maxStudents: input.maxStudents,
          minStudents: input.minStudents,
          status: input.status,
          version: sql`${schoolClass.version} + 1`,
        })
        .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, current.id), eq(schoolClass.version, input.version)))
        .returning({ id: schoolClass.id });
      // 0 rows although the row is locked: the database's policy refused it.
      if (updated.length !== 1) {
        throw new ForbiddenError({ ctx, action: "write", resource: "classes", branchId: current.branchId, reason: "role", ...entity(current.id) });
      }
      if (patternChanged) {
        await sp.delete(classPattern).where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, current.id)));
        await sp.insert(classPattern).values(patternRows(ctx, current, input.slots, await tenantTimeZone(sp, ctx.tenantId)));
      }

      // In the savepoint too: when regeneration refuses (a session was taught or given
      // attendance meanwhile), the class edit is rolled back with it.
      const hooks = deps.sessions ?? classSessionHooks;
      const today = todayIn(await tenantTimeZone(sp, ctx.tenantId), now);
      let logged: { changeId: string; notified: boolean } | null = null;
      if (tellable.length > 0) {
        logged = await logClassUpdate(sp, ctx, {
          id: current.id,
          branchId: current.branchId,
          previous: { teacherId: current.teacherId, roomId: current.roomId, startDate: current.startDate, slots: currentSlots },
          next: input,
          notify: input.notifyFamilies,
          hasSessions: await hasComingSessions(sp, ctx, current.id, now),
          today,
        });
        familiesNotified = logged.notified;
      }
      await writeAudit(sp, {
        action: "class.updated",
        entityType: "class",
        entityId: current.id,
        branchId: current.branchId,
        metadata: {
          fields: changed,
          status: input.status,
          teacherId: input.teacherId,
          roomId: input.roomId,
          appliedFrom: today,
          ...(logged ? { changeId: logged.changeId, familiesNotified: logged.notified } : {}),
        },
        request: deps.request,
      });
      await auditClashOverride(sp, gate, current, "class_updated", deps.request);
      if (scheduleChanged) await hooks.regenerate(sp, ctx, { classId: current.id, reason: "schedule_changed", request: deps.request });
      guests = await settleSessionGuests(sp, { ctx, request: deps.request }, guestsBefore, () => current.branchId, "class_rescheduled");
      // After regeneration (#455): a schedule change deletes and re-plans every session with the new
      // teacher and room, so carrying first would move sessions about to be deleted into the new room
      // and trip room_double_booking on a state the clash check never judged. Now it only touches
      // the sessions that survive (all of them, when the schedule did not change).
      if (!unscheduled && (changed.includes("teacherId") || changed.includes("roomId"))) {
        await hooks.carryTeacherAndRoom(sp, ctx, {
          classId: current.id,
          teacher: changed.includes("teacherId") ? { from: current.teacherId, to: input.teacherId } : undefined,
          room: changed.includes("roomId") ? { from: current.roomId, to: input.roomId } : undefined,
          from: now,
        });
      }
    });
  } catch (e) {
    if (e instanceof ScheduleLockedError) return scheduleLocked();
    if (isRoomTaken(e)) return roomTakenFailure(tx, ctx, proposal);
    const known = guardFailure(e);
    if (known) return known;
    throw e;
  }
  return ok({ id: current.id, overRoomCapacity, clashWarnings: gate.warnings, guests, familiesNotified });
}

const previewFields = {
  startDate: z.iso.date(),
  slots: z.array(slotSchema).min(1).max(MAX_SLOTS),
  teacherId: z.uuid(),
  roomId: z.uuid(),
  maxStudents: optionalWholeNumber(MAX_CLASS_SIZE),
};
/** `classId`: the opening of an unscheduled planned class (#145); its roster is checked as at the confirmation (#395). */
const previewCreateSchema = z.strictObject({ branchId: z.uuid(), courseId: z.uuid(), classId: z.uuid().optional(), ...previewFields });
const previewUpdateSchema = z.strictObject({ id: z.uuid(), ...previewFields });

/**
 * What saving would find (issue #100 AC2): the clashes of the sessions a new class (create fields)
 * or an edit (the same fields with `id`) would put, without writing anything. The form calls it,
 * debounced, when the pattern, dates, teacher or room change. Same validation and checks as the save.
 */
export async function previewClassClashes(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<ClassClashPreview>> {
  authorize(ctx, "write", "classes", null, entity());
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  type Extra = Pick<ClassClashPreview, "guests" | "notice">;
  const noExtra: Extra = { guests: [], notice: null };
  const empty = async (plannedEndDate: string | null, extra: Extra): Promise<ClassClashPreview> => {
    const s = await getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]);
    return {
      clashes: [],
      blocked: false,
      needsOverride: false,
      canOverride: (s["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role),
      travelBufferMinutes: s["schedule.travel_buffer_minutes"],
      sessionCount: 0,
      plannedEndDate,
      timeZone,
      ...extra,
    };
  };
  const done = (report: ClashReport, sessionCount: number, plannedEndDate: string | null, extra: Extra) => ok({ ...report, sessionCount, plannedEndDate, timeZone, ...extra });

  const isEdit = typeof raw === "object" && raw !== null && "id" in raw;
  if (!isEdit) {
    const parsed = previewCreateSchema.safeParse(raw);
    if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
    const input = parsed.data;
    authorize(ctx, "write", "classes", input.branchId, entity());
    const problems = planProblems({ slots: input.slots, maxStudents: input.maxStudents ?? MAX_CLASS_SIZE, minStudents: null });
    if (problems) return problems;
    const [b] = await tx.select({ status: branch.status }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.id, input.branchId)));
    if (b?.status !== "active") return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
    const [c] = await tx.select({ id: course.id }).from(course).where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, input.courseId)));
    if (!c) return fail("not_found");
    if (input.classId !== undefined) {
      // RLS: a class of another tenant or a branch the user does not have does not exist for them.
      const [opened] = await tx
        .select({ id: schoolClass.id, branchId: schoolClass.branchId, courseId: schoolClass.courseId })
        .from(schoolClass)
        .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, input.classId)));
      if (!opened || opened.branchId !== input.branchId.toLowerCase() || opened.courseId !== input.courseId.toLowerCase()) return fail("not_found");
      if (await hasSessions(tx, ctx, opened.id)) return fail("class_opening.already_scheduled");
    }
    if (!(await references(tx, ctx, input.branchId, input.teacherId, input.roomId))) return fail("not_found");
    const notReady = await sessionReadiness(tx, ctx, input.branchId, input.teacherId, input.roomId);
    if (notReady) return notReady;
    const proposal = await createProposal(tx, ctx, input);
    if (!proposal) return ok(await empty(null, noExtra));
    return done(await checkClashes(tx, ctx, proposal.draft), proposal.draft.sessions.length, proposal.plannedEndDate, noExtra);
  }

  const parsed = previewUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const [current] = await tx.select().from(schoolClass).where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, input.id)));
  if (!current) return fail("not_found");
  authorize(ctx, "write", "classes", current.branchId, entity(current.id));
  const problems = planProblems({ slots: input.slots, maxStudents: input.maxStudents ?? MAX_CLASS_SIZE, minStudents: null });
  if (problems) return problems;
  const currentSlots = (
    await tx
      .select({ weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime })
      .from(classPattern)
      .where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, current.id)))
  ).map((s) => ({ weekday: s.weekday, startTime: toHhMm(s.startTime), endTime: toHhMm(s.endTime) }));
  const patternChanged = !samePattern(input.slots, currentSlots);
  const schedule = patternChanged || input.startDate !== current.startDate;
  if (schedule && (await scheduleLockingSessionCount(tx, ctx, current.id)) > 0) {
    return fail("classes.schedule_locked", { fields: { slots: "classes.schedule_locked" } });
  }
  if (!(await references(tx, ctx, current.branchId, input.teacherId, input.roomId))) return fail("not_found");
  if (schedule) {
    const notReady = await sessionReadiness(tx, ctx, current.branchId, input.teacherId, input.roomId);
    if (notReady) return notReady;
  }
  const proposal = await editProposal(
    tx,
    ctx,
    current,
    input,
    { schedule, teacher: input.teacherId !== current.teacherId, room: input.roomId !== current.roomId, max: input.maxStudents !== current.maxStudents },
    now,
  );
  const sessionsExist = await hasSessions(tx, ctx, current.id);
  const comingExist = await hasComingSessions(tx, ctx, current.id, now);
  const extra: Extra = {
    guests: schedule && sessionsExist ? await listSessionGuests(tx, ctx, { classId: current.id }) : [],
    notice: await classNoticePreview(tx, ctx, {
      classId: current.id,
      changes: noticeFields([
        ...(input.teacherId !== current.teacherId ? ["teacherId"] : []),
        ...(input.roomId !== current.roomId ? ["roomId"] : []),
        ...(patternChanged ? ["pattern"] : []),
        ...(input.startDate !== current.startDate ? ["startDate"] : []),
      ]),
      hasSessions: comingExist,
      today: todayIn(timeZone, now),
    }),
  };
  if (!proposal) return ok(await empty(current.plannedEndDate, extra));
  return done(await checkClashes(tx, ctx, proposal.draft), proposal.draft.sessions.length, proposal.plannedEndDate, extra);
}

/** One session of a class for the class detail (#38 AC6): times in the tenant's zone. */
export type ClassSessionView = {
  id: string;
  sequenceNo: number;
  /** Local date `YYYY-MM-DD` and ISO weekday of the start, in the tenant's time zone. */
  date: string;
  weekday: number;
  /** Local `HH:mm`. */
  startTime: string;
  endTime: string;
  roomName: string | null;
  teacherName: string | null;
  substituteName: string | null;
  /** The session's own room and teacher (ids, for the session editor, #101) and its version. */
  roomId: string | null;
  teacherId: string | null;
  version: number;
  status: ClassSessionStatus;
  /** The syllabus lesson planned for the session (#99), when there is one the user may read. */
  lessonNumber: number | null;
  lessonTitle: string | null;
  /** Attendance is recorded: the session is not moved or cancelled any more (#101). */
  hasAttendance: boolean;
  /** A closure re-plan created or put it back although it clashes: it needs fixing by hand (#102). */
  clashFlagged: boolean;
};

export type ClassDetail = { cls: ClassView; timeZone: string; today: string; sessions: ClassSessionView[] };

/**
 * A class with its sessions (#38 AC6, AC8), or null when the user may not see it: another
 * center or a branch the user does not have (RLS hides it: not found, no hint it exists), or,
 * for a teacher, a class they are not the class teacher of. Accountant and HR read it like the
 * planners; nobody gets tuition here. A teacher sees only the sessions they teach or substitute
 * (class_session_teacher_select).
 */
export async function getClassDetail(tx: Tx, ctx: PermissionContext, classId: string, now: Date = new Date()): Promise<ClassDetail | null> {
  authorize(ctx, "read", "classes", null, entity(classId));
  const [row] = await tx
    .select({ branchId: schoolClass.branchId })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  if (!row || !can(ctx, "read", "classes", row.branchId)) return null;
  // Same rules as the list (a teacher: their own classes only).
  const [cls] = await listClasses(tx, ctx, [row.branchId], { classId });
  if (!cls) return null;
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const substitute = alias(teacher, "substitute");
  const rows = await tx
    .select({
      id: classSession.id,
      sequenceNo: classSession.sequenceNo,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      status: classSession.status,
      roomId: classSession.roomId,
      teacherId: classSession.teacherId,
      version: classSession.version,
      roomName: room.name,
      teacherName: teacher.fullName,
      substituteName: substitute.fullName,
      lessonNumber: syllabusLesson.sequenceNo,
      lessonTitle: syllabusLesson.title,
      hasAttendance: sql<boolean>`exists (select 1 from ${attendance} a where a.tenant_id = ${classSession.tenantId} and a.class_session_id = ${classSession.id})`,
      flaggedAt: classSession.clashFlaggedAt,
    })
    .from(classSession)
    .leftJoin(syllabusLesson, and(eq(syllabusLesson.tenantId, classSession.tenantId), eq(syllabusLesson.id, classSession.syllabusLessonId)))
    .leftJoin(room, and(eq(room.tenantId, classSession.tenantId), eq(room.id, classSession.roomId)))
    .leftJoin(teacher, and(eq(teacher.tenantId, classSession.tenantId), eq(teacher.id, classSession.teacherId)))
    .leftJoin(substitute, and(eq(substitute.tenantId, classSession.tenantId), eq(substitute.id, classSession.substituteTeacherId)))
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId)))
    .orderBy(asc(classSession.startsAt), asc(classSession.sequenceNo));
  const sessions = rows.map((r) => {
    const start = toLocal(r.startsAt, timeZone);
    return {
      id: r.id,
      sequenceNo: r.sequenceNo,
      date: start.date,
      weekday: start.weekday,
      startTime: start.time,
      endTime: toLocal(r.endsAt, timeZone).time,
      roomName: r.roomName,
      teacherName: r.teacherName,
      substituteName: r.substituteName,
      roomId: r.roomId,
      teacherId: r.teacherId,
      version: r.version,
      status: r.status,
      lessonNumber: r.lessonNumber,
      lessonTitle: r.lessonTitle,
      hasAttendance: r.hasAttendance,
      clashFlagged: r.flaggedAt !== null && (r.status === "scheduled" || r.status === "moved"),
    };
  });
  return { cls, timeZone, today: todayIn(timeZone, now), sessions };
}
