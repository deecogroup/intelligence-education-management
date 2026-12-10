// Teacher timetable (issue #40): a teacher's sessions across every branch they teach at, for
// the teacher's phone screens (today, week, session page) and for the owner's and branch
// managers' view of a teacher. Rules:
// - Who (AC7, permission map `teacher_timetable`): a teacher reads their own timetable, the
//   profile linked to their login (app_current_teacher_id(): role teacher, active profile);
//   the owner and branch managers read any teacher of their branches (home branch or a branch
//   taught at). Sales, accountant and HR are refused (403, audited). A teacher the caller may
//   not see is `null` (404, no hint it exists).
// - What (AC1, AC4, AC7): app_teacher_timetable(teacher, from, to) (SECURITY DEFINER since 0086,
//   signed-in staff only, the caller's context), so the class_session policies decide what is detailed: a teacher sees the sessions they teach or
//   substitute (and those of their classes covered by a substitute, kind `replaced`); a branch
//   manager sees full details at their branches. Every other busy slot of the teacher comes as
//   `busy` with its times only; a branch the caller does not hold is not named. Class, course, room and branch names are joined
//   here under the caller's policies.
// - Closures (AC5): center-wide ones and those of the teacher's branches the caller holds.
// - Session page (AC3, AC7): one session the caller may read with its roster, names only
//   (app_session_roster, defaults row 23). A teacher gets only sessions they teach or
//   substitute (the class_session policy, checked here again); anything else is `null` (404).
// - No pay data anywhere (AC "Roles denied"). Times are UTC in the database and shown as local
//   `HH:mm` in the tenant's time zone.
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { branch, classSession, course, holiday, room, schoolClass, teacher, teacherBranch, tenant, type ClassEnrolmentTag, type ClassSessionStatus, type Tx } from "@/db";
import { isoWeekday, toLocal } from "@/features/classes/plan";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import type { TimetableWeek } from "./week";

export type TimetableKind = "teacher" | "substitute" | "replaced" | "busy";

export type TimetableEntry = {
  /** Stable key for lists (session id, or busy slot times and position; never a branch id). */
  key: string;
  kind: TimetableKind;
  /** Local date `YYYY-MM-DD` and `HH:mm` times in the tenant's time zone. */
  date: string;
  startTime: string;
  endTime: string;
  /** Null for a branch the caller does not hold: its id is not handed out. */
  branchId: string | null;
  /** Null for a branch the caller does not hold (shown as "another branch"). */
  branchName: string | null;
  /** Null for a busy slot (no details). */
  sessionId: string | null;
  classId: string | null;
  classCode: string | null;
  className: string | null;
  courseName: string | null;
  roomName: string | null;
  status: ClassSessionStatus | null;
};

export type TimetableClosure = { name: string; branchName: string | null; startDate: string; endDate: string };

export type TimetableDay = { date: string; weekday: number; closures: TimetableClosure[]; entries: TimetableEntry[] };

export type TimetableTeacher = { id: string; fullName: string };

/** The signed-in user's own teacher profile, for the teacher screens. */
export type OwnTeacher =
  | { status: "ok"; teacher: TimetableTeacher }
  /** Role teacher, but no active profile linked to the login (AC8). */
  | { status: "no_profile" }
  /** Owner or branch manager: they open a teacher's timetable from the staff screens. */
  | { status: "not_teacher" };

export type SessionPageView = {
  id: string;
  kind: Exclude<TimetableKind, "busy">;
  date: string;
  weekday: number;
  startTime: string;
  endTime: string;
  status: ClassSessionStatus;
  /** The class (#173: the link to its tests). */
  classId: string;
  classCode: string;
  className: string;
  courseName: string | null;
  roomName: string | null;
  branchName: string | null;
  /** Names only (defaults row 23). */
  roster: { studentId: string; fullName: string; tag: ClassEnrolmentTag }[];
};

const teacherEntity = (id?: string) => ({ entity: { type: "teacher" as const, id } });

/** The tenant's time zone (default Asia/Ho_Chi_Minh). */
export async function tenantTimeZone(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  return row?.tz ?? "Asia/Ho_Chi_Minh";
}

/** Throws ForbiddenError (403, audited by the caller) unless the role has a timetable screen. */
export function authorizeTimetable(ctx: PermissionContext, teacherId?: string) {
  // ownRows: a teacher reads their own timetable; the profile lookup and RLS decide which.
  authorize(ctx, "read", "teacher_timetable", null, { ...teacherEntity(teacherId), ownRows: true });
}

/** The signed-in teacher's own profile (AC1, AC8). */
export async function getOwnTeacher(tx: Tx, ctx: PermissionContext): Promise<OwnTeacher> {
  authorizeTimetable(ctx);
  if (ctx.role !== "teacher") return { status: "not_teacher" };
  const [row] = await tx
    .select({ id: teacher.id, fullName: teacher.fullName })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), sql`${teacher.id} = app_current_teacher_id()`));
  return row ? { status: "ok", teacher: row } : { status: "no_profile" };
}

/**
 * A teacher whose timetable the caller may open (AC7), or null: a teacher only themself; the
 * owner any teacher of the center; a branch manager a teacher whose home branch or a branch
 * taught at is one of theirs.
 */
export async function getTimetableTeacher(tx: Tx, ctx: PermissionContext, teacherId: string): Promise<TimetableTeacher | null> {
  authorizeTimetable(ctx, teacherId);
  if (ctx.role === "teacher") {
    const own = await getOwnTeacher(tx, ctx);
    return own.status === "ok" && own.teacher.id === teacherId ? own.teacher : null;
  }
  const [row] = await tx
    .select({ id: teacher.id, fullName: teacher.fullName, homeBranchId: teacher.homeBranchId })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, teacherId)));
  if (!row) return null;
  const branches = new Set([row.homeBranchId, ...(await teacherBranchIds(tx, ctx, teacherId))]);
  if (![...branches].some((b) => ctx.branchIds.includes(b))) return null;
  return { id: row.id, fullName: row.fullName };
}

async function teacherBranchIds(tx: Tx, ctx: PermissionContext, teacherId: string): Promise<string[]> {
  const rows = await tx
    .select({ branchId: teacherBranch.branchId })
    .from(teacherBranch)
    .where(and(eq(teacherBranch.tenantId, ctx.tenantId), eq(teacherBranch.teacherId, teacherId)));
  return rows.map((r) => r.branchId);
}

type TimetableRow = {
  kind: TimetableKind;
  starts_ms: number;
  ends_ms: number;
  branch_id: string;
  branch_name: string | null;
  class_session_id: string | null;
  class_id: string | null;
  class_code: string | null;
  class_name: string | null;
  course_name: string | null;
  room_name: string | null;
  status: ClassSessionStatus | null;
};

/**
 * The teacher's sessions and busy slots in [from, to), in time order. Call only for a teacher
 * returned by getOwnTeacher() or getTimetableTeacher(). The database decides what is detailed.
 */
export async function getTeacherTimetable(
  tx: Tx,
  ctx: PermissionContext,
  teacherId: string,
  range: { from: Date; to: Date },
  timeZone: string,
): Promise<TimetableEntry[]> {
  authorizeTimetable(ctx, teacherId);
  const rows = (await tx.execute(sql`
    select t.kind, (extract(epoch from t.starts_at) * 1000)::float8 as starts_ms,
           (extract(epoch from t.ends_at) * 1000)::float8 as ends_ms,
           t.branch_id, b.name as branch_name, t.class_session_id, t.class_id,
           c.code as class_code, c.name as class_name, co.name as course_name, r.name as room_name, t.status
      from app_teacher_timetable(${teacherId}::uuid, ${range.from.toISOString()}::timestamptz, ${range.to.toISOString()}::timestamptz) t
      left join branch b on b.tenant_id = ${ctx.tenantId} and b.id = t.branch_id
      left join class c on c.tenant_id = ${ctx.tenantId} and c.id = t.class_id
      left join course co on co.tenant_id = ${ctx.tenantId} and co.id = c.course_id
      left join room r on r.tenant_id = ${ctx.tenantId} and r.id = t.room_id
     order by t.starts_at, t.ends_at, b.code, c.code`)) as unknown as TimetableRow[];
  return rows.map((r, i) => {
    const start = toLocal(new Date(r.starts_ms), timeZone);
    const detailed = r.kind !== "busy" && r.class_session_id !== null;
    const held = ctx.branchIds.includes(r.branch_id);
    return {
      key: detailed ? r.class_session_id! : `busy-${r.starts_ms}-${r.ends_ms}-${i}`,
      kind: detailed ? r.kind : "busy",
      date: start.date,
      startTime: start.time,
      endTime: toLocal(new Date(r.ends_ms), timeZone).time,
      // Branches the caller does not hold are neither named nor identified (as on the teacher list).
      branchId: held ? r.branch_id : null,
      branchName: held ? r.branch_name : null,
      sessionId: detailed ? r.class_session_id : null,
      classId: detailed ? r.class_id : null,
      classCode: detailed ? r.class_code : null,
      className: detailed ? r.class_name : null,
      courseName: detailed ? r.course_name : null,
      roomName: detailed ? r.room_name : null,
      status: detailed ? r.status : null,
    };
  });
}

/**
 * Closures that touch [startDate, endDate] (AC5): center-wide ones and those of the teacher's
 * branches that the caller holds (a branch manager never learns another branch's closure names
 * from here).
 */
export async function listTimetableClosures(
  tx: Tx,
  ctx: PermissionContext,
  teacherId: string,
  startDate: string,
  endDate: string,
): Promise<(TimetableClosure & { branchId: string | null })[]> {
  const [home] = await tx
    .select({ id: teacher.homeBranchId })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, teacherId)));
  const ids = [...new Set([...(home ? [home.id] : []), ...(await teacherBranchIds(tx, ctx, teacherId))])].filter((b) =>
    ctx.branchIds.includes(b),
  );
  const rows = await tx
    .select({ branchId: holiday.branchId, name: holiday.name, startDate: holiday.startDate, endDate: holiday.endDate, branchName: branch.name })
    .from(holiday)
    .leftJoin(branch, and(eq(branch.tenantId, holiday.tenantId), eq(branch.id, holiday.branchId)))
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        lte(holiday.startDate, endDate),
        gte(holiday.endDate, startDate),
        ids.length ? or(isNull(holiday.branchId), inArray(holiday.branchId, ids)) : isNull(holiday.branchId),
      ),
    )
    .orderBy(asc(holiday.startDate), asc(holiday.name));
  return rows.map((r) => ({ ...r, branchName: r.branchId === null ? null : r.branchName }));
}

/** Entries and closures by day, for `days` (local dates in order). */
export function groupByDay(days: readonly string[], entries: readonly TimetableEntry[], closures: readonly TimetableClosure[]): TimetableDay[] {
  return days.map((date) => ({
    date,
    weekday: isoWeekday(date),
    closures: closures.filter((c) => c.startDate <= date && date <= c.endDate).map(({ name, branchName, startDate, endDate }) => ({ name, branchName, startDate, endDate })),
    entries: entries.filter((e) => e.date === date),
  }));
}

/** A week of the teacher's timetable (AC2, AC4, AC5). */
export async function getTimetableWeek(tx: Tx, ctx: PermissionContext, teacherId: string, week: TimetableWeek, timeZone: string): Promise<TimetableDay[]> {
  const entries = await getTeacherTimetable(tx, ctx, teacherId, week, timeZone);
  const closures = await listTimetableClosures(tx, ctx, teacherId, week.start, week.end);
  return groupByDay(week.days, entries, closures);
}

/**
 * One session for the teacher's session page (AC3), or null when the caller may not read it
 * (AC7: another teacher's session is a 404). Teachers only: sessions they teach or substitute,
 * or of their class covered by a substitute (`replaced`). Other roles get null (the owner and
 * branch managers open classes from the staff screens).
 */
export async function getSessionPage(tx: Tx, ctx: PermissionContext, sessionId: string, timeZone: string): Promise<SessionPageView | null> {
  authorizeTimetable(ctx);
  const [s] = await tx
    .select({
      id: classSession.id,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      status: classSession.status,
      teacherId: classSession.teacherId,
      substituteTeacherId: classSession.substituteTeacherId,
      branchId: classSession.branchId,
      classId: classSession.classId,
      classCode: schoolClass.code,
      className: schoolClass.name,
      courseName: course.name,
      roomName: room.name,
      branchName: branch.name,
    })
    .from(classSession)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
    .leftJoin(course, and(eq(course.tenantId, schoolClass.tenantId), eq(course.id, schoolClass.courseId)))
    .leftJoin(room, and(eq(room.tenantId, classSession.tenantId), eq(room.id, classSession.roomId)))
    .leftJoin(branch, and(eq(branch.tenantId, classSession.tenantId), eq(branch.id, classSession.branchId)))
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)));
  if (!s || !ctx.branchIds.includes(s.branchId)) return null;
  const own = await getOwnTeacher(tx, ctx);
  if (own.status !== "ok") return null;
  const viewer = own.teacher.id;
  // The class_session policy already hides other teachers' sessions; checked again here.
  if (s.teacherId !== viewer && s.substituteTeacherId !== viewer) return null;
  const kind: SessionPageView["kind"] = s.substituteTeacherId === viewer ? "substitute" : s.substituteTeacherId !== null ? "replaced" : "teacher";
  const roster = (await tx.execute(
    sql`select student_id, full_name, tag from app_session_roster(${sessionId}::uuid)`,
  )) as unknown as { student_id: string; full_name: string; tag: ClassEnrolmentTag }[];
  const start = toLocal(s.startsAt, timeZone);
  return {
    id: s.id,
    kind,
    date: start.date,
    weekday: start.weekday,
    startTime: start.time,
    endTime: toLocal(s.endsAt, timeZone).time,
    status: s.status,
    classId: s.classId,
    classCode: s.classCode,
    className: s.className,
    courseName: s.courseName,
    roomName: s.roomName,
    branchName: s.branchName,
    roster: roster.map((r) => ({ studentId: r.student_id, fullName: r.full_name, tag: r.tag })),
  };
}
