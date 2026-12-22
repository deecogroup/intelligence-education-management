// Trial places (issue #154, slice C's half; architecture.md §4 "Migrated: trial lessons"). A trial
// is a roster place (class_enrolment, tag `trial`, no enrolment) for ONE local day. This file is
// the only writer of those rows; slice D's src/features/trials/service.ts books and cancels
// through it and owns the lead's stage and the family's message. Rules:
// - Who: owner, branch managers and sales of the class's branch (permission map `classes` write;
//   the policies check the role again). A session the caller cannot see is `not_found`.
// - Capacity (defaults rows 24, 228): the trial counts on its day only. The places covering the
//   session's local day (any tag, paused ones too) plus one against the smaller of the class
//   maximum and the capacity of the session's room (falling back to the class's). The class row
//   is locked FOR UPDATE first, as the roster add does, so two bookings of the last seat queue.
//   Same `capacityDecision` as the roster add: nobody passes the room; owner or branch manager
//   pass the class maximum with a reason code; sales never.
// - States are derived: booked = the place exists, done / missed = its attendance mark. A place
//   with attendance cannot be cancelled (`trials.already_attended`; the foreign key also says so).
// - Defaults used: rows 24, 41, 228, 233.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { attendance, classEnrolment, schoolClass, classSession, room, type Tx } from "@/db";
import { OVERRIDE_REASON_CODES, type AuditRequest, type OverrideReasonCode } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { toLocal } from "./plan";
import { capacityDecision, rosterLimit } from "./roster-rules";

/** Longest window `listTrialSessions` answers, in days, and the most sessions it returns. */
export const TRIAL_WINDOW_DAYS = 60;
export const TRIAL_DEFAULT_DAYS = 30;
export const MAX_TRIAL_SESSIONS = 200;

export type TrialDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

export type TrialSessionOption = {
  classSessionId: string;
  classId: string;
  classCode: string;
  className: string;
  courseId: string;
  courseName: string;
  /** ISO UTC. */
  startsAt: string;
  endsAt: string;
  /** Local date (tenant zone). */
  day: string;
  roomName: string | null;
  teacherName: string | null;
  /** Places covering that day, every tag. */
  count: number;
  /** rosterLimit(maxStudents, the session room's capacity). */
  limit: number;
  /** count >= limit (owner or branch manager may still pass the class maximum, never the room). */
  full: boolean;
  /** The class maximum and the session room's capacity, for the dialog's own capacity hint. */
  maxStudents: number;
  roomCapacity: number | null;
};

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const addDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const listSchema = z.strictObject({
  branchId: z.uuid(),
  courseId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

type OptionRow = {
  classSessionId: string;
  classId: string;
  classCode: string;
  className: string;
  courseId: string;
  courseName: string;
  startsMs: number;
  endsMs: number;
  day: string;
  roomName: string | null;
  teacherName: string | null;
  count: number;
  maxStudents: number;
  roomCapacity: number | null;
};

/**
 * Sessions a lead can be booked into: planned or open classes of the branch, sessions scheduled
 * or moved that have not started, in a local-day window (default today to today + 30 days, at most
 * 60 days, at most 200 items by start). The counts come in the same statement (no N+1).
 */
export async function listTrialSessions(
  tx: Tx,
  ctx: PermissionContext,
  raw: unknown,
  now: Date = new Date(),
): Promise<Result<{ items: TrialSessionOption[]; more: boolean }>> {
  authorize(ctx, "write", "classes", null, { entity: { type: "class" } });
  authorize(ctx, "write", "leads", null, { entity: { type: "student" } });
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  authorize(ctx, "write", "classes", input.branchId, { entity: { type: "branch", id: input.branchId } });
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const today = todayIn(timeZone, now);
  const from = input.from ?? today;
  const to = input.to ?? addDays(from, TRIAL_DEFAULT_DAYS);
  if (to < from || to > addDays(from, TRIAL_WINDOW_DAYS)) return fail("validation.invalid");
  const rows = (await tx.execute(sql`
    select s.id::text as "classSessionId", c.id::text as "classId", c.code as "classCode", c.name as "className",
           co.id::text as "courseId", co.name as "courseName",
           (extract(epoch from s.starts_at) * 1000)::float8 as "startsMs",
           (extract(epoch from s.ends_at) * 1000)::float8 as "endsMs",
           ((s.starts_at at time zone ${timeZone})::date)::text as day,
           r.name as "roomName", t.full_name as "teacherName",
           (select count(*)::int from class_enrolment ce
             where ce.tenant_id = s.tenant_id and ce.class_id = s.class_id
               and ce.joined_on <= (s.starts_at at time zone ${timeZone})::date
               and (ce.left_on is null or ce.left_on >= (s.starts_at at time zone ${timeZone})::date)) as count,
           c.max_students as "maxStudents", r.capacity::int as "roomCapacity"
      from class_session s
      join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
      join course co on co.tenant_id = c.tenant_id and co.id = c.course_id
      left join room r on r.tenant_id = s.tenant_id and r.id = coalesce(s.room_id, c.room_id)
      left join teacher t on t.tenant_id = s.tenant_id and t.id = coalesce(s.substitute_teacher_id, s.teacher_id)
     where s.tenant_id = ${ctx.tenantId} and s.branch_id = ${input.branchId}::uuid
       and c.status in ('planned', 'open') and s.status in ('scheduled', 'moved')
       and s.starts_at > ${now.toISOString()}::timestamptz
       and (s.starts_at at time zone ${timeZone})::date between ${from}::date and ${to}::date
       ${input.courseId ? sql`and c.course_id = ${input.courseId}::uuid` : sql``}
     order by s.starts_at, c.code, s.id
     limit ${MAX_TRIAL_SESSIONS + 1}`)) as unknown as OptionRow[];
  const items = rows.slice(0, MAX_TRIAL_SESSIONS).map((r): TrialSessionOption => {
    const limit = rosterLimit(r.maxStudents, r.roomCapacity);
    return {
      classSessionId: r.classSessionId,
      classId: r.classId,
      classCode: r.classCode,
      className: r.className,
      courseId: r.courseId,
      courseName: r.courseName,
      startsAt: new Date(r.startsMs).toISOString(),
      endsAt: new Date(r.endsMs).toISOString(),
      day: r.day,
      roomName: r.roomName,
      teacherName: r.teacherName,
      count: r.count,
      limit,
      full: r.count >= limit,
      maxStudents: r.maxStudents,
      roomCapacity: r.roomCapacity,
    };
  });
  return ok({ items, more: rows.length > MAX_TRIAL_SESSIONS });
}

export const placeTrialSchema = z.strictObject({
  classSessionId: z.uuid(),
  studentId: z.uuid(),
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),
});

export type TrialPlaced = {
  placeId: string;
  classId: string;
  branchId: string;
  day: string;
  startsAt: string;
  endsAt: string;
  overMaximum: boolean;
};

/**
 * Puts a student on a session's roster as a trial for that session's local day. Not an action:
 * `bookTrial` calls it in its transaction (after its own authorize). The class row is locked
 * before the places are counted.
 */
export async function placeTrial(deps: TrialDeps, ctx: PermissionContext, raw: unknown): Promise<Result<TrialPlaced>> {
  authorize(ctx, "write", "classes", null, { entity: { type: "class" } });
  const parsed = placeTrialSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const { tx } = deps;
  const [session] = await tx
    .select({
      id: classSession.id,
      classId: classSession.classId,
      branchId: classSession.branchId,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      status: classSession.status,
      roomId: classSession.roomId,
    })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, input.classSessionId)));
  if (!session) return fail("not_found");
  authorize(ctx, "write", "classes", session.branchId, { entity: { type: "class", id: session.classId } });
  // Locks the class row: concurrent bookings and roster adds of this class wait here and then count our row.
  const [cls] = await tx
    .select({ id: schoolClass.id, status: schoolClass.status, maxStudents: schoolClass.maxStudents, roomId: schoolClass.roomId })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, session.classId)))
    .for("update");
  if (!cls) return fail("not_found");
  if (cls.status !== "planned" && cls.status !== "open") return fail("classes.class_closed");
  const now = deps.now?.() ?? new Date();
  if ((session.status !== "scheduled" && session.status !== "moved") || session.startsAt <= now) return fail("trials.session_not_open");
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const day = toLocal(session.startsAt, timeZone).date;

  const [counted] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(classEnrolment)
    .where(
      and(
        eq(classEnrolment.tenantId, ctx.tenantId),
        eq(classEnrolment.classId, cls.id),
        sql`${classEnrolment.joinedOn} <= ${day}::date and (${classEnrolment.leftOn} is null or ${classEnrolment.leftOn} >= ${day}::date)`,
      ),
    );
  const roomId = session.roomId ?? cls.roomId;
  const [roomRow] = roomId
    ? await tx.select({ capacity: room.capacity }).from(room).where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, roomId)))
    : [];
  const roomCapacity = roomRow?.capacity ?? null;
  const reasonCode: OverrideReasonCode | null = input.reasonCode ?? null;
  const decision = capacityDecision({
    current: counted.n,
    adding: 1,
    maxStudents: cls.maxStudents,
    roomCapacity,
    role: ctx.role,
    hasReason: reasonCode !== null,
  });
  if (!decision.ok) {
    return fail(decision.code, {
      meta: { count: counted.n, max: cls.maxStudents, limit: rosterLimit(cls.maxStudents, roomCapacity), room: roomCapacity ?? cls.maxStudents },
    });
  }
  try {
    const [row] = await tx.transaction((sp) =>
      sp
        .insert(classEnrolment)
        .values({
          tenantId: ctx.tenantId,
          branchId: session.branchId,
          classId: cls.id,
          enrolmentId: null,
          studentId: input.studentId,
          joinedOn: day,
          leftOn: day,
          tag: "trial",
        })
        .returning({ id: classEnrolment.id }),
    );
    return ok({
      placeId: row.id,
      classId: cls.id,
      branchId: session.branchId,
      day,
      startsAt: session.startsAt.toISOString(),
      endsAt: session.endsAt.toISOString(),
      overMaximum: decision.overMaximum,
    });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23505") return fail("trials.already_booked");
    if (c.code === "23514" && c.constraint_name === "class_enrolment_trial_student") return fail("trials.other_branch");
    if (c.code === "42501") return fail("auth.forbidden");
    throw e;
  }
}

export type TrialRemoved = { classId: string; branchId: string; studentId: string; day: string; startsAt: string | null };

/** Cancels a trial place that has no attendance: the row is deleted. */
export async function removeTrialPlace(deps: TrialDeps, ctx: PermissionContext, raw: unknown): Promise<Result<TrialRemoved>> {
  authorize(ctx, "write", "classes", null, { entity: { type: "class" } });
  const parsed = z.strictObject({ placeId: z.uuid() }).safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const placeId = parsed.data.placeId.toLowerCase();
  const { tx } = deps;
  const [place] = await tx
    .select({
      id: classEnrolment.id,
      classId: classEnrolment.classId,
      branchId: classEnrolment.branchId,
      studentId: classEnrolment.studentId,
      day: classEnrolment.joinedOn,
    })
    .from(classEnrolment)
    .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, placeId), eq(classEnrolment.tag, "trial")))
    .for("update");
  if (!place) return fail("not_found");
  authorize(ctx, "write", "classes", place.branchId, { entity: { type: "class", id: place.classId } });
  const [marked] = await tx
    .select({ id: attendance.id })
    .from(attendance)
    .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.classEnrolmentId, place.id)))
    .limit(1);
  if (marked) return fail("trials.already_attended");
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const [lesson] = (await tx.execute(sql`select (extract(epoch from min(s.starts_at)) * 1000)::float8 as ms
      from class_session s
     where s.tenant_id = ${ctx.tenantId} and s.class_id = ${place.classId}::uuid and s.status <> 'cancelled'
       and (s.starts_at at time zone ${timeZone})::date = ${place.day}::date`)) as unknown as { ms: number | null }[];
  try {
    await tx.transaction((sp) => sp.delete(classEnrolment).where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, place.id))));
  } catch (e) {
    const c = pgError(e);
    // attendance_class_enrolment_fk: a mark was saved between the check and the delete.
    if (c.code === "23503") return fail("trials.already_attended");
    if (c.code === "42501") return fail("auth.forbidden");
    throw e;
  }
  return ok({
    classId: place.classId,
    branchId: place.branchId,
    studentId: place.studentId,
    day: place.day,
    startsAt: lesson?.ms == null ? null : new Date(lesson.ms).toISOString(),
  });
}
