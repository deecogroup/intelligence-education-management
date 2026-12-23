// Weekly calendar of a branch (issue #140, defaults rows 35 and 41): one branch-week of sessions
// by room, teacher or class, read only. Rules:
// - Who (permission `schedule_calendar`): the owner, branch managers, sales, accountants and HR
//   read the branches they hold; a teacher is refused (403, audited by the caller): their own
//   week is the teacher timetable. Whether a click may open the session editor (#101) is
//   `canPlan` (write `classes` at the branch); the editor's service and the database check it
//   again.
// - What: the branch's sessions of the week (any status; a cancelled one stays visible and is
//   marked), with class, local time, room, teacher and substitute; booked room bookings
//   (#107) in the room view, and in the teacher view those a teacher leads. Closed days are
//   listed, not blocking.
// - Other branches (row 35): in the teacher view a teacher's time at another branch (a session
//   or a leave part there) comes from `teacher_busy_slot` as "busy" with times only; its class,
//   room, branch and reason are never read (the app has no grant on the source columns).
// - Same branch, roles that do not read leave (sales, accountants; #553, row 35): a leave at this branch is a
//   neutral "busy" block (times only, never the type or the reason), derived from the branch's own busy slots.
// - Cost: a fixed number of statements per view, however many sessions the week has (no N+1):
//   branch, time zone, sessions (one join with class, room, teacher, substitute and an attendance
//   `exists`), closed days, plus rooms and bookings (room view), teachers, bookings and busy
//   slots and approved leave of the branch (teacher view). Pure grouping is in ./calendar-rules.ts.
import { and, asc, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { attendance, branch, classSession, holiday, room, roomBooking, schoolClass, teacher, teacherBranch, teacherBusySlot, type Tx } from "@/db";
import { addDays, mondayOf } from "@/features/classes/plan";
import { dayBounds } from "@/features/teachers/week";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { buildCalendarRows, CALENDAR_VIEWS, sameBranchLeaveAsBusy, type RawBooking, type RawBusy, type RawLeave, type RawSession, type WeeklyCalendar } from "./calendar-rules";

const entity = () => ({ entity: { type: "class_session" as const } });

export const weeklyCalendarInputSchema = z.strictObject({
  branchId: z.uuid(),
  /** Any local date of the week; its Monday is used. */
  weekStart: z.iso.date(),
  view: z.enum(CALENDAR_VIEWS),
});

/** Throws ForbiddenError (403) unless the role has the calendar. */
export function authorizeCalendar(ctx: PermissionContext, branchId?: string | null) {
  authorize(ctx, "read", "schedule_calendar", branchId ?? null, entity());
}

export async function getWeeklyCalendar(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<WeeklyCalendar>> {
  authorizeCalendar(ctx);
  const parsed = weeklyCalendarInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const])) });
  const { branchId, view } = parsed.data;
  authorizeCalendar(ctx, branchId);
  const [b] = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.id, branchId)));
  if (!b) return fail("not_found");

  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const weekStart = mondayOf(parsed.data.weekStart);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const from = dayBounds(weekStart, timeZone).from;
  const to = dayBounds(days[6], timeZone).to;

  const substitute = alias(teacher, "substitute");
  const sessionsQuery = tx
    .select({
      id: classSession.id,
      classId: classSession.classId,
      classCode: schoolClass.code,
      className: schoolClass.name,
      sequenceNo: classSession.sequenceNo,
      roomId: classSession.roomId,
      roomName: room.name,
      teacherId: classSession.teacherId,
      teacherName: teacher.fullName,
      substituteId: classSession.substituteTeacherId,
      substituteName: substitute.fullName,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      status: classSession.status,
      version: classSession.version,
      hasAttendance: sql<boolean>`exists (select 1 from ${attendance} a where a.tenant_id = ${classSession.tenantId} and a.class_session_id = ${classSession.id})`,
    })
    .from(classSession)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
    .leftJoin(room, and(eq(room.tenantId, classSession.tenantId), eq(room.id, classSession.roomId)))
    .leftJoin(teacher, and(eq(teacher.tenantId, classSession.tenantId), eq(teacher.id, classSession.teacherId)))
    .leftJoin(substitute, and(eq(substitute.tenantId, classSession.tenantId), eq(substitute.id, classSession.substituteTeacherId)))
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.branchId, branchId), lt(classSession.startsAt, to), gt(classSession.endsAt, from)))
    .orderBy(asc(classSession.startsAt), asc(classSession.id));

  const bookingsQuery = () =>
    tx
      .select({
        id: roomBooking.id,
        roomId: roomBooking.roomId,
        roomName: room.name,
        purpose: roomBooking.purpose,
        peopleCount: roomBooking.peopleCount,
        teacherId: roomBooking.teacherId,
        teacherName: teacher.fullName,
        startsAt: roomBooking.startsAt,
        endsAt: roomBooking.endsAt,
      })
      .from(roomBooking)
      .innerJoin(room, and(eq(room.tenantId, roomBooking.tenantId), eq(room.id, roomBooking.roomId)))
      .leftJoin(teacher, and(eq(teacher.tenantId, roomBooking.tenantId), eq(teacher.id, roomBooking.teacherId)))
      .where(
        and(
          eq(roomBooking.tenantId, ctx.tenantId),
          eq(roomBooking.branchId, branchId),
          eq(roomBooking.status, "booked"),
          lt(roomBooking.startsAt, to),
          gt(roomBooking.endsAt, from),
          view === "teacher" ? sql`${roomBooking.teacherId} is not null` : undefined,
        ),
      )
      .orderBy(asc(roomBooking.startsAt), asc(roomBooking.id));

  const closedQuery = tx
    .select({ startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        sql`${holiday.startDate} <= ${days[6]}::date`,
        sql`${holiday.endDate} >= ${days[0]}::date`,
        or(isNull(holiday.branchId), eq(holiday.branchId, branchId)),
      ),
    );

  const roomsQuery = () =>
    tx
      .select({ id: room.id, name: room.name, isActive: room.isActive })
      .from(room)
      .where(and(eq(room.tenantId, ctx.tenantId), eq(room.branchId, branchId)));
  const teachersQuery = () =>
    tx
      .select({ id: teacher.id, fullName: teacher.fullName })
      .from(teacher)
      .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id)))
      .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.isActive, true), eq(teacherBranch.branchId, branchId)));
  // Other branches only (the sessions and bookings here are shown with their details); times only.
  const busyQuery = () =>
    tx
      .select({ id: teacherBusySlot.id, teacherId: teacherBusySlot.teacherId, startsAt: teacherBusySlot.startsAt, endsAt: teacherBusySlot.endsAt })
      .from(teacherBusySlot)
      .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacherBusySlot.tenantId), eq(teacherBranch.teacherId, teacherBusySlot.teacherId), eq(teacherBranch.branchId, branchId)))
      .where(and(eq(teacherBusySlot.tenantId, ctx.tenantId), ne(teacherBusySlot.branchId, branchId), lt(teacherBusySlot.startsAt, to), gt(teacherBusySlot.endsAt, from)))
      .orderBy(asc(teacherBusySlot.startsAt), asc(teacherBusySlot.id));

  // #553: this branch's own busy slots, read only by roles that do not read leave (sales, accountants). Times and ids
  // only (the app has no grant on the source columns, so it cannot tell leave from a session here); the slots that
  // match a session or booking of the week are dropped by `sameBranchLeaveAsBusy`, what is left is leave, shown as a
  // neutral "Bận" with no type and no reason. The leave tables themselves stay unreadable for these roles.
  const ownBranchBusyQuery = () =>
    tx
      .select({ id: teacherBusySlot.id, teacherId: teacherBusySlot.teacherId, startsAt: teacherBusySlot.startsAt, endsAt: teacherBusySlot.endsAt })
      .from(teacherBusySlot)
      .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacherBusySlot.tenantId), eq(teacherBranch.teacherId, teacherBusySlot.teacherId), eq(teacherBranch.branchId, branchId)))
      .where(and(eq(teacherBusySlot.tenantId, ctx.tenantId), eq(teacherBusySlot.branchId, branchId), lt(teacherBusySlot.startsAt, to), gt(teacherBusySlot.endsAt, from)))
      .orderBy(asc(teacherBusySlot.startsAt), asc(teacherBusySlot.id));

  // #375: approved leave at this branch, as a "Nghỉ" block on the teacher's line. Read as the caller: only the
  // owner, branch managers and HR of the branch read leave parts (leave_request_part policies), so for sales and
  // accountants this is empty and nothing is hidden by the screen. Ids and times only; the reason column is not read.
  const leaveQuery = async (): Promise<RawLeave[]> => {
    const found = (await tx.execute(sql`
      select p.id::text as id, p.teacher_id::text as "teacherId", lb.starts_at as "startsAt", lb.ends_at as "endsAt"
        from leave_request_part p
        join leave_request r on r.tenant_id = p.tenant_id and r.id = p.leave_request_id
        cross join lateral app_leave_bounds(r.starts_on, r.ends_on, r.starts_time, r.ends_time) lb
       where p.tenant_id = ${ctx.tenantId}::uuid and p.branch_id = ${branchId}::uuid and p.status = 'approved' and r.status = 'active'
         and lb.starts_at < ${to.toISOString()}::timestamptz and lb.ends_at > ${from.toISOString()}::timestamptz
       order by lb.starts_at, p.id`)) as unknown as { id: string; teacherId: string; startsAt: Date | string; endsAt: Date | string }[];
    // A raw statement returns timestamps as text: make them instants.
    return found.map((r) => ({ id: r.id, teacherId: r.teacherId, startsAt: new Date(r.startsAt), endsAt: new Date(r.endsAt) }));
  };

  const sessions = (await sessionsQuery) as RawSession[];
  const closed = await closedQuery;
  let rooms: { id: string; name: string; isActive: boolean }[] = [];
  let teachers: { id: string; fullName: string }[] = [];
  let bookings: RawBooking[] = [];
  let busy: RawBusy[] = [];
  let leave: RawLeave[] = [];
  if (view === "room") {
    rooms = await roomsQuery().orderBy(asc(sql`lower(${room.name})`), asc(room.id));
    bookings = (await bookingsQuery()) as RawBooking[];
  } else if (view === "teacher") {
    teachers = await teachersQuery();
    bookings = (await bookingsQuery()) as RawBooking[];
    busy = await busyQuery();
    if (can(ctx, "read", "leave_requests", branchId)) leave = await leaveQuery();
    else busy = [...busy, ...sameBranchLeaveAsBusy(await ownBranchBusyQuery(), sessions, bookings, busy)];
  }

  const rows = buildCalendarRows({ view, timeZone, rooms, teachers, sessions, bookings, busy, leave, days });
  return ok({
    branchId,
    view,
    weekStart,
    timeZone,
    closedDays: days.filter((d) => closed.some((r) => r.startDate <= d && d <= r.endDate)),
    rows,
    canPlan: can(ctx, "write", "classes", branchId),
    showsAbsence: can(ctx, "read", "leave_requests", branchId),
  });
}

