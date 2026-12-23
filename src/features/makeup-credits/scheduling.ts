// Scheduling a make-up credit (issue #126, slice B; architecture.md §4 "Migrated: make-up
// scheduling"). Staff put an available credit into a session of another class of the same course
// (a one-day `makeup` place, written by slice C's src/features/classes/makeup-places.ts) or into a
// separate make-up lesson (a room booking with a teacher, slice C's createRoomBooking); this file
// owns the credit's lifecycle around it, the clash check, the family's messages and the audit.
// Rules:
// - Who (permission `makeup_scheduling`): owner, branch managers and sales of the credit's branch.
//   HR, accountants, teachers and other branches: 403 (audited by the entry point); a credit the
//   caller cannot see is `not_found`. A separate lesson's marks (`makeup_booking_marks`): the
//   booking's teacher, owner and the branch's managers.
// - One transaction per action. Moving = unbook then book, in a savepoint: any refusal puts the
//   old booking back (nothing half done). Lock order: credit, then class (placeMakeup).
// - Clashes (#100, defaults row 312): the student's other places and booked separate make-ups
//   overlapping the time. Sales are stopped; the owner and branch managers pass with a reason.
// - Messages (AC5, defaults row 317): only for a session of another class: `makeup_confirmation`
//   when the student's latest `messages` consent is granted (staff may untick), and
//   `makeup_reminder` `messaging.makeup_reminder_hours_before` hours before the start (none when booked
//   less than an hour before that). A separate lesson sends nothing yet.
// - Audit entries carry ids, the local day, codes and outcomes only; no names, phones or text.
// - Defaults used: rows 5, 196, 310-317.
import { and, eq, sql } from "drizzle-orm";
import { classSession, schoolClass, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { checkClashes } from "@/features/clashes/service";
import type { ClassClashesDetails, Clash } from "@/features/clashes/types";
import { listMakeupSessions, placeMakeup, removeMakeupPlace } from "@/features/classes/makeup-places";
import { toLocal } from "@/features/classes/plan";
import { cancelRoomBooking, createRoomBooking, findRoomUseMany, updateRoomBooking } from "@/features/room-bookings/service";
import type { RoomBookingView } from "@/features/room-bookings/types";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { messagesConsentGranted } from "@/features/students/consent";
import { fail, ok, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings/read";
import { clashDecision, reminderSendAt, searchWindow, separateLengthOk } from "./scheduling-rules";
import {
  bookingRosterSchema,
  creditIdSchema,
  markBookingSchema,
  scheduleMakeupSchema,
  separateOptionsSchema,
  unscheduleMakeupSchema,
} from "./scheduling-schema";
import type {
  MakeupBookingRoster,
  MakeupBooked,
  MakeupOptions,
  MakeupScheduled,
  SeparateOptions,
  SharedLessonOption,
} from "./scheduling-types";

export { scheduleMakeupSchema } from "./scheduling-schema";
export type { MakeupBooked, MakeupOptions, MakeupScheduled, SeparateOptions, SharedLessonOption } from "./scheduling-types";

export type MakeupSchedulingDeps = { tx: Tx; request?: AuditRequest; now?: () => Date; jobs?: JobSender };

const entity = (id?: string) => ({ entity: { type: "student" as const, id } });
const bookingEntity = (id?: string) => ({ entity: { type: "room_booking" as const, id } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** Thrown inside a savepoint to undo its writes and answer a refusal. */
class Rollback extends Error {
  constructor(readonly result: Result<never>) {
    super("makeup scheduling: rolled back");
  }
}

async function inSavepoint<T>(tx: Tx, work: (sp: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await tx.transaction(async (sp) => {
      const r = await work(sp as unknown as Tx);
      if (!r.ok) throw new Rollback(r as Result<never>);
      return r;
    });
  } catch (e) {
    if (e instanceof Rollback) return e.result;
    throw e;
  }
}

type CreditRow = {
  id: string;
  version: number;
  status: string;
  kind: "excused" | "exception";
  branchId: string;
  enrolmentId: string;
  enrolmentStatus: string;
  studentId: string;
  courseId: string;
  courseName: string;
  courseLevel: string | null;
  sessionMinutes: number;
  missedLessonId: string | null;
  missedOn: string;
  validUntil: string | null;
  expired: boolean;
  scheduledSessionId: string | null;
  scheduledBookingId: string | null;
};

/** The credit as the caller may see it (row security), optionally locked for the change. */
async function loadCredit(tx: Tx, ctx: PermissionContext, creditId: string, timeZone: string, lock: boolean): Promise<CreditRow | null> {
  const rows = (await tx.execute(sql`
    select m.id::text as id, m.version::int as version, m.status, m.kind, m.branch_id::text as "branchId",
           m.enrolment_id::text as "enrolmentId", e.status as "enrolmentStatus", m.student_id::text as "studentId",
           co.id::text as "courseId", co.name as "courseName", co.level as "courseLevel", co.session_minutes::int as "sessionMinutes",
           ms.syllabus_lesson_id::text as "missedLessonId",
           (ms.starts_at at time zone ${timeZone})::date::text as "missedOn",
           case when m.expires_at is null then null else ((m.expires_at at time zone ${timeZone})::date - 1)::text end as "validUntil",
           (m.expires_at is not null and m.expires_at <= now()) as expired,
           m.scheduled_class_session_id::text as "scheduledSessionId", m.scheduled_room_booking_id::text as "scheduledBookingId"
      from makeup_credit m
      join enrolment e on e.tenant_id = m.tenant_id and e.id = m.enrolment_id
      join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
      join class_session ms on ms.tenant_id = m.tenant_id and ms.id = m.missed_class_session_id
     where m.tenant_id = ${ctx.tenantId}::uuid and m.id = ${creditId}::uuid
     ${lock ? sql`for update of m` : sql``}`)) as unknown as CreditRow[];
  return rows[0] ?? null;
}

/** Where a booked credit is now, or null (a place or booking that is gone). */
async function bookedOf(tx: Tx, ctx: PermissionContext, c: CreditRow, timeZone: string): Promise<MakeupBooked | null> {
  if (c.scheduledSessionId) {
    const [r] = (await tx.execute(sql`
      select s.id::text as "classSessionId", cl.id::text as "classId", cl.code as "classCode", cl.name as "className",
             (extract(epoch from s.starts_at) * 1000)::float8 as "startsMs", (extract(epoch from s.ends_at) * 1000)::float8 as "endsMs",
             (s.starts_at at time zone ${timeZone})::date::text as day,
             (select ce.id::text from class_enrolment ce
               where ce.tenant_id = s.tenant_id and ce.class_id = s.class_id and ce.makeup_credit_id = ${c.id}::uuid and ce.tag = 'makeup'
                 and ce.joined_on = (s.starts_at at time zone ${timeZone})::date limit 1) as "placeId"
        from class_session s join class cl on cl.tenant_id = s.tenant_id and cl.id = s.class_id
       where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${c.scheduledSessionId}::uuid`)) as unknown as {
      classSessionId: string;
      classId: string;
      classCode: string;
      className: string;
      startsMs: number;
      endsMs: number;
      day: string;
      placeId: string | null;
    }[];
    if (!r || !r.placeId) return null;
    return {
      kind: "session",
      classSessionId: r.classSessionId,
      classId: r.classId,
      classCode: r.classCode,
      className: r.className,
      startsAt: new Date(r.startsMs).toISOString(),
      endsAt: new Date(r.endsMs).toISOString(),
      day: r.day,
      placeId: r.placeId,
    };
  }
  if (c.scheduledBookingId) {
    const [r] = (await tx.execute(sql`
      select b.id::text as id, rm.name as "roomName", t.full_name as "teacherName",
             (extract(epoch from b.starts_at) * 1000)::float8 as "startsMs", (extract(epoch from b.ends_at) * 1000)::float8 as "endsMs",
             (b.starts_at at time zone ${timeZone})::date::text as day
        from room_booking b
        join room rm on rm.tenant_id = b.tenant_id and rm.id = b.room_id
        left join teacher t on t.tenant_id = b.tenant_id and t.id = b.teacher_id
       where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${c.scheduledBookingId}::uuid`)) as unknown as {
      id: string;
      roomName: string;
      teacherName: string | null;
      startsMs: number;
      endsMs: number;
      day: string;
    }[];
    if (!r) return null;
    return {
      kind: "separate",
      roomBookingId: r.id,
      roomName: r.roomName,
      teacherName: r.teacherName,
      startsAt: new Date(r.startsMs).toISOString(),
      endsAt: new Date(r.endsMs).toISOString(),
      day: r.day,
    };
  }
  return null;
}

/** The common opening of the three reads/writes on a credit: authorize, load, authorize again. */
async function openCredit(
  tx: Tx,
  ctx: PermissionContext,
  creditId: string,
  action: "read" | "write",
  lock: boolean,
): Promise<Result<{ credit: CreditRow; timeZone: string }>> {
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const credit = await loadCredit(tx, ctx, creditId.toLowerCase(), timeZone, lock);
  if (!credit) return fail("not_found");
  authorize(ctx, action, "makeup_scheduling", credit.branchId, entity(credit.id));
  if (credit.status !== "available" && credit.status !== "scheduled") return fail("makeup.credit_not_available");
  return ok({ credit, timeZone });
}

// -------------------------------------------------------------------------------------------
// Reads for the dialog

/** AC1: the credit, the sessions it can go into (same lesson first) and what it is booked into now. */
export async function getMakeupOptions(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<MakeupOptions>> {
  authorize(ctx, "read", "makeup_scheduling", null, entity());
  const parsed = creditIdSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const opened = await openCredit(tx, ctx, parsed.data.creditId, "write", false);
  if (!opened.ok) return opened;
  const { credit, timeZone } = opened.data;
  const settings = await getTenantSettings(tx, ["makeup.search_days"]);
  const window = searchWindow(todayIn(timeZone, now), settings["makeup.search_days"] as number);
  const [list, scheduled, shared] = await Promise.all([
    listMakeupSessions(
      tx,
      ctx,
      {
        branchId: credit.branchId,
        courseId: credit.courseId,
        studentId: credit.studentId,
        enrolmentId: credit.enrolmentId,
        missedLessonId: credit.missedLessonId,
        from: window.from,
        to: window.to,
      },
      now,
    ),
    credit.status === "scheduled" ? bookedOf(tx, ctx, credit, timeZone) : Promise.resolve(null),
    credit.enrolmentStatus === "active" ? listSharedLessons(tx, ctx, credit, window, timeZone, now) : Promise.resolve([] as SharedLessonOption[]),
  ]);
  return ok({
    credit: {
      id: credit.id,
      version: credit.version,
      enrolmentId: credit.enrolmentId,
      studentId: credit.studentId,
      branchId: credit.branchId,
      courseId: credit.courseId,
      courseName: credit.courseName,
      missedOn: credit.missedOn,
      validUntil: credit.validUntil,
      status: credit.status as "available" | "scheduled",
      scheduled,
    },
    window,
    sessions: list.items,
    more: list.more,
    separate: { sessionMinutes: credit.sessionMinutes },
    shared,
  });
}

/**
 * #422 item 4 (defaults row 313): separate make-up lessons of the credit's branch that start in the search window, are
 * booked, led by a teacher, and still have a free place (the room's capacity minus the credits already booked into it).
 * Lessons the student already holds a place in (this or another credit) are left out. Names are the room's and the
 * teacher's only: no other student is named here. The course and level are shown, and whether the course is the
 * credit's own (#553): joining a lesson of another course stays allowed (owner decision, row 313), it is only labelled.
 */
async function listSharedLessons(
  tx: Tx,
  ctx: PermissionContext,
  credit: CreditRow,
  window: { from: string; to: string },
  timeZone: string,
  now: Date,
): Promise<SharedLessonOption[]> {
  const rows = (await tx.execute(sql`
    select b.id::text as id, rm.name as "roomName", t.full_name as "teacherName", rm.capacity::int as capacity,
           (extract(epoch from b.starts_at) * 1000)::float8 as "startsMs", (extract(epoch from b.ends_at) * 1000)::float8 as "endsMs",
           (b.starts_at at time zone ${timeZone})::date::text as day,
           fc.id::text as "courseId", fc.name as "courseName", fc.level as "courseLevel",
           (select count(*)::int from makeup_credit m
             where m.tenant_id = b.tenant_id and m.scheduled_room_booking_id = b.id and m.status in ('scheduled', 'used')) as taken
      from room_booking b
      join room rm on rm.tenant_id = b.tenant_id and rm.id = b.room_id
      join teacher t on t.tenant_id = b.tenant_id and t.id = b.teacher_id
      -- The lesson's course is the course of the student booked first (its earliest credit).
      left join lateral (select co.id, co.name, co.level
                           from makeup_credit m
                           join enrolment e on e.tenant_id = m.tenant_id and e.id = m.enrolment_id
                           join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
                          where m.tenant_id = b.tenant_id and m.scheduled_room_booking_id = b.id and m.status in ('scheduled', 'used')
                          order by m.scheduled_at nulls last, m.id limit 1) fc on true
     where b.tenant_id = ${ctx.tenantId}::uuid and b.branch_id = ${credit.branchId}::uuid and b.purpose = 'makeup' and b.status = 'booked'
       and (select count(*) from makeup_credit m
             where m.tenant_id = b.tenant_id and m.scheduled_room_booking_id = b.id and m.status in ('scheduled', 'used')) between 1 and rm.capacity - 1
       and b.starts_at > ${now.toISOString()}::timestamptz
       and (b.starts_at at time zone ${timeZone})::date between ${window.from}::date and ${window.to}::date
       and not exists (select 1 from makeup_credit m
                        where m.tenant_id = b.tenant_id and m.scheduled_room_booking_id = b.id and m.status in ('scheduled', 'used')
                          and m.student_id = ${credit.studentId}::uuid)
     order by b.starts_at, b.id
     limit 50`)) as unknown as { id: string; roomName: string; teacherName: string | null; capacity: number; startsMs: number; endsMs: number; day: string; taken: number; courseId: string | null; courseName: string | null; courseLevel: string | null }[];
  return rows
    .filter((r) => r.taken >= 1 && r.taken < r.capacity)
    .map((r) => ({
      roomBookingId: r.id,
      roomName: r.roomName,
      teacherName: r.teacherName,
      startsAt: new Date(r.startsMs).toISOString(),
      endsAt: new Date(r.endsMs).toISOString(),
      day: r.day,
      taken: r.taken,
      capacity: r.capacity,
      courseName: r.courseName,
      level: r.courseLevel,
      sameCourse: r.courseId !== null && r.courseId === credit.courseId,
    }));
}

/** AC3: free rooms and the branch's teachers for a separate lesson at the given time. */
export async function getSeparateMakeupOptions(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<SeparateOptions>> {
  authorize(ctx, "read", "makeup_scheduling", null, entity());
  const parsed = separateOptionsSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const startsAt = new Date(parsed.data.startsAt);
  const endsAt = new Date(parsed.data.endsAt);
  const opened = await openCredit(tx, ctx, parsed.data.creditId, "write", false);
  if (!opened.ok) return opened;
  const { credit } = opened.data;
  if (!separateLengthOk(startsAt, endsAt) || startsAt <= now) return fail("validation.invalid");

  const rooms = (await tx.execute(sql`
    select id::text as id, name, capacity::int as capacity from room
     where tenant_id = ${ctx.tenantId}::uuid and branch_id = ${credit.branchId}::uuid and is_active
     order by name, id`)) as unknown as { id: string; name: string; capacity: number }[];
  const use = await findRoomUseMany(tx, ctx, rooms.map((r) => ({ key: r.id, roomId: r.id, startsAt, endsAt })));
  const free = rooms.filter((r) => (use.get(r.id) ?? []).length === 0);

  const teachers = (await tx.execute(sql`
    select t.id::text as id, t.full_name as name, (${credit.courseLevel}::text is not null and ${credit.courseLevel}::text = any(t.levels)) as "teachesLevel"
      from teacher t
      join teacher_branch tb on tb.tenant_id = t.tenant_id and tb.teacher_id = t.id and tb.branch_id = ${credit.branchId}::uuid
     where t.tenant_id = ${ctx.tenantId}::uuid and t.is_active
     order by t.full_name, t.id`)) as unknown as { id: string; name: string; teachesLevel: boolean }[];
  const busy = new Set<string>();
  const unavailable = new Set<string>();
  if (teachers.length > 0) {
    // One proposed lesson per teacher, keyed by the teacher: the same checks the class planner uses.
    const report = await checkClashes(tx, ctx, {
      branchId: credit.branchId,
      sessions: teachers.map((t) => ({ key: t.id, startsAt, endsAt, teacherId: t.id, roomId: null })),
      classId: null,
      kinds: ["teacher", "teacher_unavailable"],
    });
    for (const c of report.clashes) {
      if (c.kind === "teacher") busy.add(c.key);
      else if (c.kind === "teacher_unavailable") unavailable.add(c.key);
    }
  }
  return ok({
    rooms: free,
    teachers: teachers
      .map((t) => ({ ...t, busy: busy.has(t.id), unavailable: unavailable.has(t.id) }))
      .sort(
        (a, b) =>
          Number(a.busy || a.unavailable) - Number(b.busy || b.unavailable) ||
          Number(b.teachesLevel) - Number(a.teachesLevel) ||
          a.name.localeCompare(b.name, "vi") ||
          a.id.localeCompare(b.id),
      ),
  });
}

/** Students booked into a separate lesson (credits scheduled or used on it). */
async function bookedCount(tx: Tx, ctx: PermissionContext, bookingId: string): Promise<number> {
  const [r] = (await tx.execute(sql`
    select count(*)::int as n from makeup_credit
     where tenant_id = ${ctx.tenantId}::uuid and scheduled_room_booking_id = ${bookingId}::uuid and status in ('scheduled', 'used')`)) as unknown as { n: number }[];
  return r?.n ?? 0;
}

/**
 * Keeps a shared separate lesson's head count (`people_count`, which the room-booking screens and the capacity guard read)
 * equal to the students booked into it (at least 1), through the room-booking service so it is checked and audited like
 * any change to a booking. Locks the booking row first, so two students joining at once are counted one after the other.
 */
async function syncHeadCount(deps: MakeupSchedulingDeps, ctx: PermissionContext, bookingId: string, joining: number): Promise<Result<{ capacity: number; count: number }>> {
  const { tx } = deps;
  const [b] = (await tx.execute(sql`
    select b.version::int as version, b.room_id::text as "roomId", b.purpose, b.teacher_id::text as "teacherId", b.note, b.people_count::int as "peopleCount",
           b.status, rm.capacity::int as capacity,
           to_char(b.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "startsAt",
           to_char(b.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "endsAt"
      from room_booking b join room rm on rm.tenant_id = b.tenant_id and rm.id = b.room_id
     where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${bookingId}::uuid for update of b`)) as unknown as {
    version: number;
    roomId: string;
    purpose: "makeup";
    teacherId: string | null;
    note: string | null;
    peopleCount: number;
    status: string;
    capacity: number;
    startsAt: string;
    endsAt: string;
  }[];
  if (!b || b.status !== "booked") return fail("makeup.booking_invalid");
  // Counted in a new statement after the lock, so it sees every credit booked or released by a transaction that held the lock before.
  const count = (await bookedCount(tx, ctx, bookingId)) + joining;
  if (count === 0) return ok({ capacity: b.capacity, count });
  // Leaving is always allowed (#553): a room made smaller than the head count later must not trap the students in it.
  // The one exception to "people_count equals the students booked": when the lesson is still over the room's capacity after
  // someone leaves, the stored head count is left as it was (the booking update would be refused for being over capacity);
  // the credits stay the source of truth and the count catches up on the next change once the lesson fits the room again.
  if (joining === 0 && count > b.capacity) return ok({ capacity: b.capacity, count });
  if (count > b.capacity) return fail("room_bookings.over_capacity", { fields: { peopleCount: "room_bookings.over_capacity" }, meta: { capacity: b.capacity }, details: { capacity: b.capacity } });
  const head = Math.max(1, count);
  if (head === b.peopleCount) return ok({ capacity: b.capacity, count });
  const saved = await updateRoomBooking(deps, ctx, {
    id: bookingId,
    version: b.version,
    roomId: b.roomId,
    startsAt: b.startsAt,
    endsAt: b.endsAt,
    purpose: b.purpose,
    peopleCount: head,
    teacherId: b.teacherId,
    note: b.note,
  });
  if (!saved.ok) return saved;
  return ok({ capacity: b.capacity, count });
}

// -------------------------------------------------------------------------------------------
// Clashes

/**
 * The student's clashes with a proposed make-up time (#100's student kind: places on any roster
 * that day) plus the student's other booked separate make-ups, which that check cannot see.
 */
async function studentClashReport(
  tx: Tx,
  ctx: PermissionContext,
  q: { credit: CreditRow; startsAt: Date; endsAt: Date; excludeSessionIds: string[]; excludeBookingId: string | null },
) {
  const report = await checkClashes(tx, ctx, {
    branchId: q.credit.branchId,
    sessions: [{ key: "makeup", startsAt: q.startsAt, endsAt: q.endsAt, teacherId: null, roomId: null }],
    classId: null,
    studentIds: [q.credit.studentId],
    excludeSessionIds: q.excludeSessionIds,
    kinds: ["student"],
  });
  const other = (await tx.execute(sql`
    select b.id::text as id, b.starts_at, b.ends_at, st.student_code as "studentCode", st.full_name as "fullName"
      from makeup_credit m
      join room_booking b on b.tenant_id = m.tenant_id and b.id = m.scheduled_room_booking_id
      join student st on st.tenant_id = m.tenant_id and st.id = m.student_id
     where m.tenant_id = ${ctx.tenantId}::uuid and m.student_id = ${q.credit.studentId}::uuid and m.status = 'scheduled'
       and m.id <> ${q.credit.id}::uuid and b.status = 'booked'
       ${q.excludeBookingId ? sql`and b.id <> ${q.excludeBookingId}::uuid` : sql``}
       and b.starts_at < ${q.endsAt.toISOString()}::timestamptz and b.ends_at > ${q.startsAt.toISOString()}::timestamptz`)) as unknown as {
    id: string;
    starts_at: Date | string;
    ends_at: Date | string;
    studentCode: string;
    fullName: string;
  }[];
  if (other.length === 0) return report;
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const extra: Clash[] = other.map((r) => ({
    key: "makeup",
    date: toLocal(q.startsAt, timeZone).date,
    startsAt: q.startsAt.toISOString(),
    endsAt: q.endsAt.toISOString(),
    kind: "student",
    severity: "override",
    studentId: q.credit.studentId,
    studentCode: r.studentCode,
    fullName: r.fullName,
    with: {
      classSessionId: r.id,
      classId: r.id,
      className: "",
      classCode: "",
      separateMakeup: true,
      startsAt: new Date(r.starts_at).toISOString(),
      endsAt: new Date(r.ends_at).toISOString(),
    },
  }));
  return { ...report, clashes: [...report.clashes, ...extra], needsOverride: true };
}

// -------------------------------------------------------------------------------------------
// Unbooking (shared by the move and the unschedule action)

type Unbooked = { target: "place" | "booking"; classId: string | null; roomBookingId: string | null; makeupOn: string; startsAt: string };

/** Credit back to available, then the place removed or the lonely separate booking cancelled. Not started only. */
async function unbookInTx(deps: MakeupSchedulingDeps, ctx: PermissionContext, credit: CreditRow, timeZone: string): Promise<Result<{ version: number; unbooked: Unbooked }>> {
  const { tx } = deps;
  if (credit.status !== "scheduled") return fail("makeup.not_scheduled");
  const booked = await bookedOf(tx, ctx, credit, timeZone);
  const now = deps.now?.() ?? new Date();
  if (booked && new Date(booked.startsAt) <= now) return fail("makeup.already_started");
  const [updated] = (await tx.execute(sql`
    update makeup_credit set status = 'available', version = version + 1, updated_at = now()
     where tenant_id = ${ctx.tenantId}::uuid and id = ${credit.id}::uuid and version = ${credit.version}
    returning version::int as version`)) as unknown as { version: number }[];
  if (!updated) return fail("conflict.stale");
  let unbooked: Unbooked | null = null;
  if (booked?.kind === "session") {
    const removed = await removeMakeupPlace(deps, ctx, { placeId: booked.placeId });
    if (!removed.ok) return removed;
    unbooked = { target: "place", classId: booked.classId, roomBookingId: null, makeupOn: booked.day, startsAt: booked.startsAt };
  } else if (booked?.kind === "separate") {
    // Lock the booking, then count (this credit is already released): the last student to leave cancels the lesson.
    const synced = await syncHeadCount(deps, ctx, booked.roomBookingId, 0);
    if (!synced.ok) return synced;
    if (synced.data.count === 0) {
      const [b] = (await tx.execute(sql`
        select version::int as version from room_booking where tenant_id = ${ctx.tenantId}::uuid and id = ${booked.roomBookingId}::uuid`)) as unknown as { version: number }[];
      if (b) {
        const cancelled = await cancelRoomBooking(deps, ctx, { id: booked.roomBookingId, version: b.version });
        if (!cancelled.ok) return cancelled;
      }
    }
    unbooked = { target: "booking", classId: null, roomBookingId: booked.roomBookingId, makeupOn: booked.day, startsAt: booked.startsAt };
  }
  // A booking whose place or booking is gone (released by a changed session): the credit was reset above.
  return ok({
    version: updated.version,
    unbooked: unbooked ?? { target: "place", classId: null, roomBookingId: null, makeupOn: credit.missedOn, startsAt: now.toISOString() },
  });
}

// -------------------------------------------------------------------------------------------
// Schedule

/** AC2, AC3, AC5: books (or moves) a credit into a session of another class or a separate lesson. */
export async function scheduleMakeup(deps: MakeupSchedulingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<MakeupScheduled>> {
  authorize(ctx, "write", "makeup_scheduling", null, entity());
  const parsed = scheduleMakeupSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const { tx } = deps;
  const now = deps.now?.() ?? new Date();

  const opened = await openCredit(tx, ctx, input.creditId, "write", true);
  if (!opened.ok) return opened;
  const { credit, timeZone } = opened.data;
  if (credit.version !== input.version) return fail("conflict.stale");
  if (credit.expired) return fail("makeup.credit_expired");

  // The target's time, and what makes it eligible.
  let startsAt: Date;
  let endsAt: Date;
  let sessionId: string | null = null;
  if (input.target.kind === "session") {
    const [row] = await tx
      .select({
        id: classSession.id,
        branchId: classSession.branchId,
        startsAt: classSession.startsAt,
        endsAt: classSession.endsAt,
        status: classSession.status,
        courseId: schoolClass.courseId,
      })
      .from(classSession)
      .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
      .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, input.target.classSessionId)));
    if (!row) return fail("not_found");
    if (row.courseId !== credit.courseId || row.branchId !== credit.branchId) return fail("makeup.not_eligible");
    if ((row.status !== "scheduled" && row.status !== "moved") || row.startsAt <= now) return fail("makeup.session_not_open");
    startsAt = row.startsAt;
    endsAt = row.endsAt;
    sessionId = row.id;
  } else if (input.target.kind === "shared") {
    // A separate lesson someone else booked (defaults row 313): the same room, teacher and time, in the credit's branch.
    // The booking row is locked by this read (#553), so the time, status and teacher used for the clash check below are
    // read after the lock and cannot change before the join is saved (a change of the booking waits for this transaction).
    if (credit.enrolmentStatus !== "active") return fail("makeup.enrolment_ended");
    const [row] = (await tx.execute(sql`
      select b.branch_id::text as "branchId", b.status, b.purpose, b.teacher_id::text as "teacherId", b.starts_at as "startsAt", b.ends_at as "endsAt"
        from room_booking b
       where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${input.target.roomBookingId}::uuid
         for update of b`)) as unknown as {
      branchId: string;
      status: string;
      purpose: string;
      teacherId: string | null;
      startsAt: Date | string;
      endsAt: Date | string;
    }[];
    if (!row || row.purpose !== "makeup") return fail("not_found");
    if (row.branchId !== credit.branchId) return fail("makeup.not_eligible");
    startsAt = new Date(row.startsAt);
    endsAt = new Date(row.endsAt);
    if (row.status !== "booked" || !row.teacherId || startsAt <= now) return fail("makeup.session_not_open");
  } else {
    startsAt = new Date(input.target.startsAt);
    endsAt = new Date(input.target.endsAt);
    // A credit of an ended enrolment goes back to available (defaults row 334); it is not booked into a separate lesson.
    if (credit.enrolmentStatus !== "active") return fail("makeup.enrolment_ended");
    if (!separateLengthOk(startsAt, endsAt) || startsAt <= now) {
      return fail("validation.invalid", { fields: { startsAt: "validation.invalid" } });
    }
  }

  // Clashes (AC2, #100): a move leaves out the place it gives up.
  const current = credit.status === "scheduled" ? await bookedOf(tx, ctx, credit, timeZone) : null;
  const report = await studentClashReport(tx, ctx, {
    credit,
    startsAt,
    endsAt,
    excludeSessionIds: [...(sessionId ? [sessionId] : []), ...(current?.kind === "session" ? [current.classSessionId] : [])],
    excludeBookingId: current?.kind === "separate" ? current.roomBookingId : null,
  });
  const decision = clashDecision(report, input.clashOverride != null);
  if (decision === "needs_override") {
    const details: ClassClashesDetails = { clashes: report.clashes, canOverride: report.canOverride, timeZone };
    return fail("makeup.clashes", { details });
  }
  if (decision === "not_allowed") {
    return fail("classes.clash_override_not_allowed", { fields: { clashOverride: "classes.clash_override_not_allowed" } });
  }

  const moved = credit.status === "scheduled";
  const outcome = await inSavepoint(tx, async (sp) => {
    const sub: MakeupSchedulingDeps = { ...deps, tx: sp };
    let version = credit.version;
    if (moved) {
      const un = await unbookInTx(sub, ctx, credit, timeZone);
      if (!un.ok) return un;
      version = un.data.version;
    }
    let booked: MakeupBooked;
    let overMaximum = false;
    let sameLesson = false;
    let placeId: string | null = null;
    let warnings: string[] = [];
    const target = input.target;
    if (target.kind === "session") {
      const placed = await placeMakeup(sub, ctx, {
        classSessionId: target.classSessionId,
        creditId: credit.id,
        enrolmentId: credit.enrolmentId,
        studentId: credit.studentId,
        reasonCode: target.reasonCode ?? null,
      });
      if (!placed.ok) return placed;
      const p = placed.data;
      overMaximum = p.overMaximum;
      sameLesson = p.sameLesson;
      placeId = p.placeId;
      const [info] = (await sp.execute(sql`
        select c.id::text as "classId", c.code as "classCode", c.name as "className" from class c
         where c.tenant_id = ${ctx.tenantId}::uuid and c.id = ${p.classId}::uuid`)) as unknown as { classId: string; classCode: string; className: string }[];
      booked = {
        kind: "session",
        classSessionId: target.classSessionId,
        classId: p.classId,
        classCode: info.classCode,
        className: info.className,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
        day: p.day,
        placeId: p.placeId,
      };
      const [u] = (await sp.execute(sql`
        update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${target.classSessionId}::uuid, version = version + 1, updated_at = now()
         where tenant_id = ${ctx.tenantId}::uuid and id = ${credit.id}::uuid and version = ${version}
        returning version::int as version`)) as unknown as { version: number }[];
      if (!u) return fail("conflict.stale");
      version = u.version;
    } else if (target.kind === "shared") {
      // Lock the booking, then count (after the credit's own old booking was given up) and check; the head count includes this student.
      const synced = await syncHeadCount(sub, ctx, target.roomBookingId, 1);
      if (!synced.ok) return synced;
      const [row] = (await sp.execute(sql`
        select rm.name as "roomName", t.full_name as "teacherName"
          from room_booking b join room rm on rm.tenant_id = b.tenant_id and rm.id = b.room_id
          left join teacher t on t.tenant_id = b.tenant_id and t.id = b.teacher_id
         where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${target.roomBookingId}::uuid`)) as unknown as { roomName: string; teacherName: string | null }[];
      booked = {
        kind: "separate",
        roomBookingId: target.roomBookingId,
        roomName: row.roomName,
        teacherName: row.teacherName,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        day: toLocal(startsAt, timeZone).date,
      };
      try {
        const [u] = (await sp.transaction((inner) =>
          inner.execute(sql`
            update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${target.roomBookingId}::uuid, version = version + 1, updated_at = now()
             where tenant_id = ${ctx.tenantId}::uuid and id = ${credit.id}::uuid and version = ${version}
            returning version::int as version`),
        )) as unknown as { version: number }[];
        if (!u) return fail("conflict.stale");
        version = u.version;
      } catch (e) {
        const c = pgError(e);
        if (c.code === "23514" && c.constraint_name === "makeup_credit_enrolment_ended") return fail("makeup.enrolment_ended");
        if (c.code === "23514" && c.constraint_name === "makeup_credit_booking") return fail("makeup.booking_invalid");
        throw e;
      }
    } else {
      const created = await createRoomBooking(sub, ctx, {
        branchId: credit.branchId,
        roomId: target.roomId,
        startsAt: target.startsAt,
        endsAt: target.endsAt,
        purpose: "makeup",
        peopleCount: 1,
        teacherId: target.teacherId,
        note: target.note ?? null,
      });
      if (!created.ok) return created;
      warnings = created.data.warnings;
      const [row] = (await sp.execute(sql`
        select rm.name as "roomName", t.full_name as "teacherName"
          from room_booking b join room rm on rm.tenant_id = b.tenant_id and rm.id = b.room_id
          left join teacher t on t.tenant_id = b.tenant_id and t.id = b.teacher_id
         where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${created.data.id}::uuid`)) as unknown as { roomName: string; teacherName: string | null }[];
      booked = {
        kind: "separate",
        roomBookingId: created.data.id,
        roomName: row.roomName,
        teacherName: row.teacherName,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        day: toLocal(startsAt, timeZone).date,
      };
      try {
        const [u] = (await sp.transaction((inner) =>
          inner.execute(sql`
            update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${created.data.id}::uuid, version = version + 1, updated_at = now()
             where tenant_id = ${ctx.tenantId}::uuid and id = ${credit.id}::uuid and version = ${version}
            returning version::int as version`),
        )) as unknown as { version: number }[];
        if (!u) return fail("conflict.stale");
        version = u.version;
      } catch (e) {
        const c = pgError(e);
        // 0140 (#450): the enrolment ended after the check above (a refund or transfer in between).
        if (c.code === "23514" && c.constraint_name === "makeup_credit_enrolment_ended") return fail("makeup.enrolment_ended");
        if (c.code === "23514" && c.constraint_name === "makeup_credit_booking") return fail("makeup.booking_invalid");
        throw e;
      }
    }
    return ok({ booked, version, overMaximum, sameLesson, placeId, warnings });
  });
  if (!outcome.ok) return outcome;
  const { booked, version, overMaximum, sameLesson, placeId, warnings } = outcome.data;

  // Messages (AC5): a make-up in another class only (a separate lesson sends nothing yet).
  let confirmation: MakeupScheduled["confirmation"] = "not_sent";
  let reminderQueued = false;
  if (booked.kind === "session" && input.sendConfirmation) {
    if (await messagesConsentGranted(tx, ctx, credit.studentId)) {
      const mctx = { ...ctx, branchIds: [...ctx.branchIds] };
      await enqueueMessage(
        tx,
        mctx,
        { type: "makeup_confirmation", branchId: credit.branchId, studentId: credit.studentId, recipient: { kind: "student" }, relatedId: booked.classSessionId },
        deps.jobs,
      );
      confirmation = "queued";
      const hours = (await getTenantSettings(tx, ["messaging.makeup_reminder_hours_before"]))["messaging.makeup_reminder_hours_before"] as number;
      const sendAfter = reminderSendAt(startsAt, hours, now);
      if (sendAfter) {
        await enqueueMessage(
          tx,
          mctx,
          { type: "makeup_reminder", branchId: credit.branchId, studentId: credit.studentId, recipient: { kind: "student" }, relatedId: booked.classSessionId, sendAfter },
          deps.jobs,
        );
        reminderQueued = true;
      }
    } else confirmation = "no_consent";
  }

  const overridden = report.needsOverride && input.clashOverride ? input.clashOverride : null;
  await writeAudit(tx, {
    action: "makeup_credit.scheduled",
    entityType: "makeup_credit",
    entityId: credit.id,
    branchId: credit.branchId,
    metadata: {
      enrolmentId: credit.enrolmentId,
      studentId: credit.studentId,
      kind: credit.kind,
      target: booked.kind === "session" ? "place" : "booking",
      classId: booked.kind === "session" ? booked.classId : null,
      placeId,
      roomBookingId: booked.kind === "separate" ? booked.roomBookingId : null,
      makeupOn: booked.day,
      startsAt: booked.startsAt,
      moved,
      sameLesson,
      overMaximum,
      ...(overMaximum && input.target.kind === "session" && input.target.reasonCode ? { reasonCode: input.target.reasonCode } : {}),
      ...(overridden ? { clashReason: overridden.reasonCode } : {}),
      confirmation,
      reminderQueued,
    },
    request: deps.request,
  });
  if (overridden && booked.kind === "session") {
    const own = report.clashes.filter((c) => c.severity === "override");
    const starts = own.map((c) => c.startsAt).sort();
    await writeAudit(tx, {
      action: "class.clash_overridden",
      entityType: "class",
      entityId: booked.classId,
      branchId: credit.branchId,
      metadata: {
        reasonCode: overridden.reasonCode,
        via: "makeup_scheduled",
        kinds: ["student"],
        clashCount: own.length,
        studentIds: [credit.studentId],
        firstStartsAt: starts[0],
        lastStartsAt: starts[starts.length - 1],
      },
      request: deps.request,
    });
  }
  return ok({ creditId: credit.id, version, booked, moved, overMaximum, confirmation, reminderQueued, warnings });
}

/** Unbooks a booked credit that has not started: it is available again. Queued messages fail at the worker. */
export async function unscheduleMakeup(deps: MakeupSchedulingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ creditId: string; version: number }>> {
  authorize(ctx, "write", "makeup_scheduling", null, entity());
  const parsed = unscheduleMakeupSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const opened = await openCredit(tx, ctx, parsed.data.creditId, "write", true);
  if (!opened.ok) return opened;
  const { credit, timeZone } = opened.data;
  if (credit.version !== parsed.data.version) return fail("conflict.stale");
  const done = await inSavepoint(tx, (sp) => unbookInTx({ ...deps, tx: sp }, ctx, credit, timeZone));
  if (!done.ok) return done;
  const u = done.data.unbooked;
  await writeAudit(tx, {
    action: "makeup_credit.unscheduled",
    entityType: "makeup_credit",
    entityId: credit.id,
    branchId: credit.branchId,
    metadata: {
      enrolmentId: credit.enrolmentId,
      studentId: credit.studentId,
      target: u.target,
      classId: u.classId,
      roomBookingId: u.roomBookingId,
      makeupOn: u.makeupOn,
      startsAt: u.startsAt,
    },
    request: deps.request,
  });
  return ok({ creditId: credit.id, version: done.data.version });
}

// -------------------------------------------------------------------------------------------
// A separate lesson's roster and marks (the booking's teacher, owner, branch managers)

type BookingRow = {
  id: string;
  branchId: string;
  roomId: string;
  startsMs: number;
  endsMs: number;
  purpose: RoomBookingView["purpose"];
  peopleCount: number;
  teacherId: string | null;
  teacherName: string | null;
  note: string | null;
  status: "booked" | "cancelled";
  version: number;
  started: boolean;
  inWindow: boolean | null;
  me: string | null;
};

async function loadMakeupBooking(tx: Tx, ctx: PermissionContext, id: string): Promise<BookingRow | null> {
  const [row] = (await tx.execute(sql`
    select b.id::text as id, b.branch_id::text as "branchId", b.room_id::text as "roomId",
           (extract(epoch from b.starts_at) * 1000)::float8 as "startsMs", (extract(epoch from b.ends_at) * 1000)::float8 as "endsMs",
           b.purpose, b.people_count::int as "peopleCount", b.teacher_id::text as "teacherId", t.full_name as "teacherName",
           b.note, b.status, b.version::int as version, now() >= b.starts_at as started,
           (select now() >= w.opens_at and now() < w.closes_at from app_attendance_window(b.starts_at) w) as "inWindow",
           app_current_teacher_id()::text as me
      from room_booking b left join teacher t on t.tenant_id = b.tenant_id and t.id = b.teacher_id
     where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${id}::uuid and b.purpose = 'makeup'`)) as unknown as BookingRow[];
  if (!row || !ctx.branchIds.includes(row.branchId)) return null;
  // A teacher reads only the bookings they lead (room_booking_teacher_select decides too).
  if (ctx.role === "teacher" && (!row.me || row.me !== row.teacherId)) return null;
  return row;
}

/** Who is booked into a separate make-up lesson, and whether the caller may mark them now. */
export async function listMakeupBookingRoster(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<MakeupBookingRoster>> {
  authorize(ctx, "read", "makeup_booking_marks", null, { ...bookingEntity(), ownRows: true });
  const parsed = bookingRosterSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const b = await loadMakeupBooking(tx, ctx, parsed.data.roomBookingId.toLowerCase());
  if (!b) return fail("not_found");
  authorize(ctx, "read", "makeup_booking_marks", b.branchId, { ...bookingEntity(b.id), ownRows: true });
  const students = (await tx.execute(sql`
    select credit_id::text as "creditId", student_id::text as "studentId", student_name as name, status, version::int as version
      from app_makeup_booking_roster(${b.id}::uuid) order by student_name, credit_id`)) as unknown as MakeupBookingRoster["students"];
  const canMark = b.started && b.status === "booked" && (ctx.role === "teacher" ? b.inWindow === true : true);
  return ok({
    booking: {
      id: b.id,
      branchId: b.branchId,
      roomId: b.roomId,
      startsAt: new Date(b.startsMs).toISOString(),
      endsAt: new Date(b.endsMs).toISOString(),
      purpose: b.purpose,
      peopleCount: b.peopleCount,
      teacherId: b.teacherId,
      teacherName: b.teacherName,
      note: b.note,
      status: b.status,
      version: b.version,
      canEdit: false,
    },
    students,
    canMark,
  });
}

/** AC4 for a separate lesson: attended -> the credit is used; not attended -> available again. */
export async function markMakeupBooking(deps: MakeupSchedulingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ outcome: "used" | "unchanged" | "released" }>> {
  authorize(ctx, "write", "makeup_booking_marks", null, { ...bookingEntity(), ownRows: true });
  const parsed = markBookingSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const b = await loadMakeupBooking(tx, ctx, parsed.data.roomBookingId.toLowerCase());
  if (!b) return fail("not_found");
  authorize(ctx, "write", "makeup_booking_marks", b.branchId, { ...bookingEntity(b.id), ownRows: true });
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  try {
    const rows = await tx.transaction(
      (sp) =>
        sp.execute(sql`
          select credit_id::text as "creditId", enrolment_id::text as "enrolmentId", student_id::text as "studentId", kind, outcome
            from app_makeup_booking_mark(${b.id}::uuid, ${parsed.data.creditId}::uuid, ${parsed.data.attended})`) as unknown as Promise<
          { creditId: string; enrolmentId: string; studentId: string; kind: "excused" | "exception"; outcome: "used" | "unchanged" | "released" }[]
        >,
    );
    const r = rows[0];
    if (!r) return fail("not_found");
    if (r.outcome !== "unchanged") {
      const makeupOn = toLocal(new Date(b.startsMs), timeZone).date;
      const base = { enrolmentId: r.enrolmentId, studentId: r.studentId, kind: r.kind, target: "booking" as const, classId: null, roomBookingId: b.id, makeupOn };
      await writeAudit(tx, {
        action: r.outcome === "used" ? "makeup_credit.used" : "makeup_credit.released",
        entityType: "makeup_credit",
        entityId: r.creditId,
        branchId: b.branchId,
        metadata: r.outcome === "used" ? base : { ...base, mark: "not_attended" },
        request: deps.request,
      });
    }
    return ok({ outcome: r.outcome });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "42501") return fail("auth.forbidden");
    if (c.code === "23514" && c.constraint_name === "makeup_booking_not_open") return fail("makeup.booking_not_open");
    if (c.code === "23514" && c.constraint_name === "makeup_booking_credit") return fail("not_found");
    throw e;
  }
}

/** Whether the caller sees the schedule controls on a student profile (permission only; the flag is the page's). */
export function canScheduleMakeup(ctx: PermissionContext, branchId: string): boolean {
  return can(ctx, "write", "makeup_scheduling", branchId);
}

export type OwnMakeupBooking = { id: string; branchId: string; startsAt: string; endsAt: string; day: string; roomName: string; students: number };

/**
 * The separate make-up lessons the signed-in teacher leads in [from, to), for their timetable
 * (behind the flag, the page decides). Row security shows a teacher only their own bookings.
 */
export async function listOwnMakeupBookings(tx: Tx, ctx: PermissionContext, range: { from: Date; to: Date }): Promise<OwnMakeupBooking[]> {
  authorize(ctx, "read", "makeup_booking_marks", null, { ...bookingEntity(), ownRows: true });
  if (ctx.role !== "teacher") return [];
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const rows = (await tx.execute(sql`
    select b.id::text as id, b.branch_id::text as "branchId", (extract(epoch from b.starts_at) * 1000)::float8 as "startsMs",
           (extract(epoch from b.ends_at) * 1000)::float8 as "endsMs", rm.name as "roomName",
           (select count(*)::int from app_makeup_booking_roster(b.id)) as students
      from room_booking b join room rm on rm.tenant_id = b.tenant_id and rm.id = b.room_id
     where b.tenant_id = ${ctx.tenantId}::uuid and b.purpose = 'makeup' and b.status = 'booked'
       and b.teacher_id = app_current_teacher_id()
       and b.starts_at >= ${range.from.toISOString()}::timestamptz and b.starts_at < ${range.to.toISOString()}::timestamptz
     order by b.starts_at, b.id`)) as unknown as { id: string; branchId: string; startsMs: number; endsMs: number; roomName: string; students: number }[];
  return rows
    .filter((r) => ctx.branchIds.includes(r.branchId))
    .map((r) => ({
      id: r.id,
      branchId: r.branchId,
      startsAt: new Date(r.startsMs).toISOString(),
      endsAt: new Date(r.endsMs).toISOString(),
      day: toLocal(new Date(r.startsMs), timeZone).date,
      roomName: r.roomName,
      students: r.students,
    }));
}
