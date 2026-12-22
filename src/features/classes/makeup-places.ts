// Make-up places (issue #126, slice C's half; architecture.md §4 "Migrated: make-up scheduling").
// A make-up in another class of the same course is a roster place (class_enrolment, tag `makeup`,
// naming the credit it spends) for ONE local day. This file is the only writer of those rows;
// slice B's src/features/makeup-credits/scheduling.ts owns the credit, the clash check, the
// messages and the audit, and calls it in its own transaction (after its own authorize). Rules:
// - Who: owner, branch managers and sales of the session's branch (permission `makeup_scheduling`;
//   the class_enrolment_plan_* policies check the role again). A session the caller cannot see is
//   `not_found`.
// - Offered (defaults rows 310, 311): classes planned or open of the credit's course at its branch,
//   sessions scheduled or moved that have not started, inside the search window, with a free seat
//   (the smaller of the class maximum and the session room's capacity against the places of that
//   day, any tag), leaving out days on which the student already has a place in that class and
//   days the enrolment is paused. The same syllabus lesson as the missed session comes first.
// - Capacity (defaults row 312): the class row is locked FOR UPDATE first (as the roster add and
//   trials do), then the same `capacityDecision`: nobody passes the room; owner or branch manager
//   pass the class maximum with a reason code; sales never.
// - A place with a mark cannot be removed (`makeup.already_marked`; the foreign key also says so).
// - Defaults used: rows 24, 310, 311, 312.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { attendance, classEnrolment, classSession, room, schoolClass, type Tx } from "@/db";
import { OVERRIDE_REASON_CODES, type AuditRequest, type OverrideReasonCode } from "@/lib/audit";
import { mergedRecordFailure } from "@/lib/sql/merged-record";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { toLocal } from "./plan";
import { capacityDecision, rosterLimit } from "./roster-rules";
import { MAX_MAKEUP_SESSIONS, sortMakeupOptions, type MakeupSessionOption } from "./makeup-rules";

export type { MakeupSessionOption } from "./makeup-rules";

export type MakeupPlaceDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const entity = (id?: string) => ({ entity: { type: "class" as const, id } });

export type MakeupSessionQuery = {
  branchId: string;
  courseId: string;
  studentId: string;
  enrolmentId: string;
  /** The syllabus lesson of the missed session (null: none is "the same"). */
  missedLessonId: string | null;
  /** Local dates, inclusive. */
  from: string;
  to: string;
};

type OptionRow = {
  classSessionId: string;
  classId: string;
  classCode: string;
  className: string;
  startsMs: number;
  endsMs: number;
  day: string;
  roomName: string | null;
  teacherName: string | null;
  lessonNo: number | null;
  lessonTitle: string | null;
  sameLesson: boolean;
  count: number;
  limit: number;
};

/**
 * Sessions a credit can be booked into (AC1). Not an action: slice B calls it after its own
 * authorize. At most 100 items (`more` says there were others), counted in one statement.
 */
export async function listMakeupSessions(
  tx: Tx,
  ctx: PermissionContext,
  q: MakeupSessionQuery,
  now: Date = new Date(),
): Promise<{ items: MakeupSessionOption[]; more: boolean }> {
  authorize(ctx, "write", "makeup_scheduling", q.branchId, entity());
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const rows = (await tx.execute(sql`
    with cand as (
      select s.id, s.class_id, s.starts_at, s.ends_at, s.syllabus_lesson_id, s.room_id, s.teacher_id, s.substitute_teacher_id,
             c.code as class_code, c.name as class_name, c.max_students, c.room_id as class_room_id,
             (s.starts_at at time zone ${timeZone})::date as day
        from class_session s
        join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
       where s.tenant_id = ${ctx.tenantId} and s.branch_id = ${q.branchId}::uuid
         and c.course_id = ${q.courseId}::uuid and c.status in ('planned', 'open')
         and s.status in ('scheduled', 'moved') and s.starts_at > ${now.toISOString()}::timestamptz
         and (s.starts_at at time zone ${timeZone})::date between ${q.from}::date and ${q.to}::date
    ), counted as (
      select cand.*,
             (select count(*)::int from class_enrolment ce
               where ce.tenant_id = ${ctx.tenantId} and ce.class_id = cand.class_id
                 and ce.joined_on <= cand.day and (ce.left_on is null or ce.left_on >= cand.day)) as n,
             r.capacity::int as room_capacity
        from cand
        left join room r on r.tenant_id = ${ctx.tenantId} and r.id = coalesce(cand.room_id, cand.class_room_id)
    )
    select k.id::text as "classSessionId", k.class_id::text as "classId", k.class_code as "classCode", k.class_name as "className",
           (extract(epoch from k.starts_at) * 1000)::float8 as "startsMs",
           (extract(epoch from k.ends_at) * 1000)::float8 as "endsMs",
           k.day::text as day, k.room_name as "roomName", t.full_name as "teacherName",
           sl.sequence_no::int as "lessonNo", sl.title as "lessonTitle",
           coalesce(${q.missedLessonId}::uuid is not null and k.syllabus_lesson_id = ${q.missedLessonId}::uuid, false) as "sameLesson",
           k.n as count, least(k.max_students, coalesce(k.room_capacity, k.max_students))::int as "limit"
      from (select counted.*, rm.name as room_name
              from counted left join room rm on rm.tenant_id = ${ctx.tenantId} and rm.id = coalesce(counted.room_id, counted.class_room_id)) k
      left join teacher t on t.tenant_id = ${ctx.tenantId} and t.id = coalesce(k.substitute_teacher_id, k.teacher_id)
      left join syllabus_lesson sl on sl.tenant_id = ${ctx.tenantId} and sl.id = k.syllabus_lesson_id
     where k.n < least(k.max_students, coalesce(k.room_capacity, k.max_students))
       and not exists (
         select 1 from class_enrolment own
          where own.tenant_id = ${ctx.tenantId} and own.class_id = k.class_id and own.student_id = ${q.studentId}::uuid
            and own.joined_on <= k.day and (own.left_on is null or own.left_on >= k.day))
       and not app_enrolment_paused_on(${q.enrolmentId}::uuid, k.day)
     order by (${q.missedLessonId}::uuid is not null and k.syllabus_lesson_id = ${q.missedLessonId}::uuid) desc,
              k.starts_at, k.class_code, k.id
     limit ${MAX_MAKEUP_SESSIONS + 1}`)) as unknown as OptionRow[];
  const items = sortMakeupOptions(
    rows.slice(0, MAX_MAKEUP_SESSIONS).map(
      (r): MakeupSessionOption => ({
        classSessionId: r.classSessionId,
        classId: r.classId,
        classCode: r.classCode,
        className: r.className,
        startsAt: new Date(r.startsMs).toISOString(),
        endsAt: new Date(r.endsMs).toISOString(),
        day: r.day,
        roomName: r.roomName,
        teacherName: r.teacherName,
        lessonNo: r.lessonNo,
        lessonTitle: r.lessonTitle,
        sameLesson: r.sameLesson,
        count: r.count,
        limit: r.limit,
      }),
    ),
  );
  return { items, more: rows.length > MAX_MAKEUP_SESSIONS };
}

export const placeMakeupSchema = z.strictObject({
  classSessionId: z.uuid(),
  creditId: z.uuid(),
  enrolmentId: z.uuid(),
  studentId: z.uuid(),
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),
});

export type MakeupPlaced = {
  placeId: string;
  classId: string;
  branchId: string;
  day: string;
  startsAt: string;
  endsAt: string;
  overMaximum: boolean;
  sameLesson: boolean;
};

/**
 * Puts the student on a session's roster as a make-up for that session's local day, spending the
 * credit (the credit's own status is the caller's step). The class row is locked before the
 * places are counted.
 */
export async function placeMakeup(deps: MakeupPlaceDeps, ctx: PermissionContext, raw: unknown): Promise<Result<MakeupPlaced>> {
  authorize(ctx, "write", "makeup_scheduling", null, entity());
  const parsed = placeMakeupSchema.safeParse(raw);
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
      lessonId: classSession.syllabusLessonId,
    })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, input.classSessionId)));
  if (!session) return fail("not_found");
  authorize(ctx, "write", "makeup_scheduling", session.branchId, entity(session.classId));
  // Locks the class row: concurrent bookings and roster adds of this class wait here and then count our row.
  const [cls] = await tx
    .select({ id: schoolClass.id, status: schoolClass.status, maxStudents: schoolClass.maxStudents, roomId: schoolClass.roomId })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, session.classId)))
    .for("update");
  if (!cls) return fail("not_found");
  if (cls.status !== "planned" && cls.status !== "open") return fail("classes.class_closed");
  const now = deps.now?.() ?? new Date();
  if ((session.status !== "scheduled" && session.status !== "moved") || session.startsAt <= now) return fail("makeup.session_not_open");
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
  // The missed session's lesson, for the "same lesson" flag the audit entry carries.
  const [missed] = (await tx.execute(sql`
    select (m.syllabus_lesson_id is not null and m.syllabus_lesson_id = ${session.lessonId}::uuid) as same
      from makeup_credit c
      join class_session m on m.tenant_id = c.tenant_id and m.id = c.missed_class_session_id
     where c.tenant_id = ${ctx.tenantId} and c.id = ${input.creditId}::uuid`)) as unknown as { same: boolean }[];
  try {
    const [row] = await tx.transaction((sp) =>
      sp
        .insert(classEnrolment)
        .values({
          tenantId: ctx.tenantId,
          branchId: session.branchId,
          classId: cls.id,
          enrolmentId: input.enrolmentId,
          studentId: input.studentId,
          joinedOn: day,
          leftOn: day,
          tag: "makeup",
          makeupCreditId: input.creditId,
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
      sameLesson: missed?.same === true,
    });
  } catch (e) {
    const known = makeupPlaceFailure(e);
    if (known) return known;
    throw e;
  }
}

/** The database's refusals of a make-up place insert, as this module's codes (null: not one of them, the caller rethrows). */
export function makeupPlaceFailure(e: unknown): Result<never> | null {
  // A merged student is not "not eligible" (0159 trigger, #529): checked before the 23514 reasons below.
  const merged = mergedRecordFailure(e);
  if (merged) return merged;
  const c = pgError(e);
  if (c.code === "23505") return fail("makeup.already_on_roster");
  if (c.code === "23514" && (c.constraint_name === "class_enrolment_makeup_credit" || c.constraint_name === "class_enrolment_makeup_credit_fixed")) {
    return fail("makeup.credit_not_available");
  }
  // The 0086 course guard (an active enrolment of the class's course at its branch).
  if (c.code === "23514") return fail("makeup.not_eligible");
  // class_enrolment_makeup_credit_fk: a credit of another enrolment or student.
  if (c.code === "23503") return fail("makeup.not_eligible");
  if (c.code === "42501") return fail("auth.forbidden");
  return null;
}

export type MakeupRemoved = { classId: string; branchId: string; studentId: string; day: string };

/** Removes a make-up place that has no attendance mark: the row is deleted. */
export async function removeMakeupPlace(deps: MakeupPlaceDeps, ctx: PermissionContext, raw: unknown): Promise<Result<MakeupRemoved>> {
  authorize(ctx, "write", "makeup_scheduling", null, entity());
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
    .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, placeId), eq(classEnrolment.tag, "makeup")))
    .for("update");
  if (!place) return fail("not_found");
  authorize(ctx, "write", "makeup_scheduling", place.branchId, entity(place.classId));
  const [marked] = await tx
    .select({ id: attendance.id })
    .from(attendance)
    .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.classEnrolmentId, place.id)))
    .limit(1);
  if (marked) return fail("makeup.already_marked");
  try {
    await tx.transaction((sp) => sp.delete(classEnrolment).where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, place.id))));
  } catch (e) {
    const c = pgError(e);
    // attendance_class_enrolment_fk: a mark was saved between the check and the delete.
    if (c.code === "23503") return fail("makeup.already_marked");
    if (c.code === "42501") return fail("auth.forbidden");
    throw e;
  }
  return ok({ classId: place.classId, branchId: place.branchId, studentId: place.studentId, day: place.day });
}
