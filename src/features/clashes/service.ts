// Clash checks (issue #100, defaults rows 12, 24, 35, 41, 222-225). `checkClashes` answers, for a
// proposed set of sessions at one branch, every clash with a severity:
// - `block`: a room used by a session or booking, more students than the room holds;
// - `override`: a teacher clash (also across the center's branches, with the travel buffer) or a
//   student clash; saved only by a role in `schedule.clash_override_roles`, with a reason;
// - `warning`: the teacher's day off or hours, a closed day, more students than the class
//   maximum but within the room.
// Reads only, in the caller's transaction and row security; the number of statements does not
// depend on the number of sessions. Teacher time comes from `app_teacher_timetable` (0086), which
// tells the check what is the teacher's own class and what is only "busy"; another branch's item
// is reported as "busy" with nothing else, even to an owner who could read it (row 35).
import { and, eq, gte, inArray, lte, or, isNull, sql } from "drizzle-orm";
import { holiday, schoolClass, teacherAvailability, tenant, type Tx } from "@/db";
import { toLocal } from "@/features/classes/plan";
import { findRoomUseMany } from "@/features/room-bookings/service";
import type { RoomBookingPurpose } from "@/features/room-bookings/types";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { availabilityProblem, capacityClash, sortClashes, summarize, teacherConflict, type AvailabilityRow } from "./rules";
import {
  CLASH_KINDS,
  MAX_CLASH_STUDENTS,
  MAX_PROPOSED_SESSIONS,
  type Clash,
  type ClashDraft,
  type ClashKind,
  type ClashReport,
  type ProposedSession,
  type TeacherClashWith,
} from "./types";

/** The draft is not valid (more than the allowed sessions, an end not after the start, too many students). */
export class ClashDraftError extends Error {
  constructor(message: string) {
    super(`checkClashes: ${message}`);
    this.name = "ClashDraftError";
  }
}

const DAY_MS = 24 * 60 * 60_000;

function validate(draft: ClashDraft) {
  if (draft.sessions.length < 1 || draft.sessions.length > MAX_PROPOSED_SESSIONS) throw new ClashDraftError("1 to 400 sessions");
  if ((draft.studentIds?.length ?? 0) > MAX_CLASH_STUDENTS) throw new ClashDraftError("at most 50 students");
  const keys = new Set<string>();
  for (const s of draft.sessions) {
    const span = s.endsAt.getTime() - s.startsAt.getTime();
    if (!(span > 0) || span > DAY_MS) throw new ClashDraftError("a session ends after it starts and lasts at most 24 hours");
    if (keys.has(s.key)) throw new ClashDraftError("session keys are unique");
    keys.add(s.key);
  }
}

async function tenantZone(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  return row?.tz ?? "Asia/Ho_Chi_Minh";
}

const iso = (v: Date | string) => new Date(v).toISOString();
const uniq = <T,>(xs: readonly T[]) => [...new Set(xs)];
const uuids = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

type Local = { s: ProposedSession; date: string; weekday: number; startTime: string; endTime: string };

type TimetableRow = {
  key: string;
  kind: "teacher" | "substitute" | "replaced" | "busy";
  starts_at: Date | string;
  ends_at: Date | string;
  branch_id: string;
  class_session_id: string | null;
  class_id: string | null;
  status: string | null;
};

/**
 * Checks the proposed sessions of one branch. Owner, branch manager and sales of the branch
 * (defaults row 41); HR, accountant and teacher are refused (`ForbiddenError`). Writes nothing.
 */
export async function checkClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft): Promise<ClashReport> {
  authorize(ctx, "write", "classes", draft.branchId, { entity: { type: "class", id: draft.classId ?? undefined } });
  validate(draft);
  const want = new Set<ClashKind>(draft.kinds ?? CLASH_KINDS);
  const [settings, timeZone] = await Promise.all([
    getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]),
    tenantZone(tx, ctx.tenantId),
  ]);
  const buffer = settings["schedule.travel_buffer_minutes"];
  const canOverride = (settings["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role);

  const locals: Local[] = draft.sessions.map((s) => {
    const start = toLocal(s.startsAt, timeZone);
    return { s, date: start.date, weekday: start.weekday, startTime: start.time, endTime: toLocal(s.endsAt, timeZone).time };
  });
  const base = (l: Local) => ({ key: l.s.key, date: l.date, startsAt: l.s.startsAt.toISOString(), endsAt: l.s.endsAt.toISOString() });
  const clashes: Clash[] = [];

  // One connection: the checks run one after the other.
  if (want.has("teacher")) await teacherClashes(tx, ctx, draft, locals, buffer, base, clashes);
  if (want.has("teacher_unavailable")) await unavailableTeachers(tx, ctx, draft, locals, base, clashes);
  if (want.has("room")) await roomClashes(tx, ctx, draft, locals, base, clashes);
  if (want.has("student")) await studentClashes(tx, ctx, draft, locals, base, clashes);
  if (want.has("closed_day")) await closedDays(tx, ctx, draft, locals, base, clashes);
  if (want.has("capacity")) await capacityClashes(tx, ctx, draft, locals, base, clashes);

  const sorted = sortClashes(clashes);
  return { clashes: sorted, ...summarize(sorted, canOverride), travelBufferMinutes: buffer };
}

type Base = (l: Local) => { key: string; date: string; startsAt: string; endsAt: string };

// -------------------------------------------------------------------------------------------
// Teacher: sessions, bookings, leave and busy slots, across the center's branches

async function teacherClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft, locals: Local[], buffer: number, base: Base, out: Clash[]) {
  const withTeacher = locals.filter((l) => l.s.teacherId);
  const teacherIds = uniq(withTeacher.map((l) => l.s.teacherId!));
  if (teacherIds.length === 0) return;
  const excluded = new Set(draft.excludeSessionIds ?? []);
  const found: { l: Local; row: TimetableRow }[] = [];
  const bookingsOf = new Map<string, { id: string; purpose: RoomBookingPurpose; startsAt: string; endsAt: string }[]>();
  const first = Math.min(...withTeacher.map((l) => l.s.startsAt.getTime())) - buffer * 60_000;
  const last = Math.max(...withTeacher.map((l) => l.s.endsAt.getTime())) + buffer * 60_000;

  for (const teacherId of teacherIds) {
    const mine = withTeacher.filter((l) => l.s.teacherId === teacherId);
    // The timetable window of each proposed session is widened by the buffer on both sides, so a
    // slot at another branch less than the buffer away is found; the rules decide the rest.
    const wanted = sql.join(
      mine.map((l) => sql`(${l.s.key}::text, ${l.s.startsAt.toISOString()}::timestamptz, ${l.s.endsAt.toISOString()}::timestamptz)`),
      sql`, `,
    );
    const rows = (await tx.execute(sql`
      with p(key, starts_at, ends_at) as (values ${wanted})
      select p.key, t.kind, t.starts_at, t.ends_at, t.branch_id::text as branch_id,
             t.class_session_id::text as class_session_id, t.class_id::text as class_id, t.status
        from p
        cross join lateral app_teacher_timetable(
          ${teacherId}::uuid,
          p.starts_at - make_interval(mins => ${buffer}::int),
          p.ends_at + make_interval(mins => ${buffer}::int)
        ) t
    `)) as unknown as TimetableRow[];
    const byKey = new Map(mine.map((l) => [l.s.key, l]));
    for (const row of rows) found.push({ l: byKey.get(row.key)!, row });

    // Bookings of this teacher at the proposal's branch, to name a booked slot by its purpose.
    const bookings = (await tx.execute(sql`
      select b.id::text as id, b.purpose, b.starts_at, b.ends_at
        from room_booking b
       where b.tenant_id = ${ctx.tenantId} and b.teacher_id = ${teacherId}::uuid and b.branch_id = ${draft.branchId}::uuid
         and b.status = 'booked' and b.starts_at < ${new Date(last).toISOString()}::timestamptz and b.ends_at > ${new Date(first).toISOString()}::timestamptz
    `)) as unknown as { id: string; purpose: RoomBookingPurpose; starts_at: Date | string; ends_at: Date | string }[];
    bookingsOf.set(
      teacherId,
      bookings.map((b) => ({ id: b.id, purpose: b.purpose, startsAt: iso(b.starts_at), endsAt: iso(b.ends_at) })),
    );
  }

  // Class names for the sessions at the proposal's branch that are not the class's own.
  const kept = found.filter(({ row }) => {
    if (row.kind === "replaced" || row.status === "cancelled") return false;
    if (row.class_session_id && excluded.has(row.class_session_id)) return false;
    return !(draft.classId && row.class_id === draft.classId);
  });
  const classIds = uniq(kept.filter(({ row }) => row.class_id && row.branch_id === draft.branchId).map(({ row }) => row.class_id!));
  const classes = new Map<string, { name: string; code: string }>();
  if (classIds.length > 0) {
    const rows = await tx
      .select({ id: schoolClass.id, name: schoolClass.name, code: schoolClass.code })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), inArray(schoolClass.id, classIds)));
    for (const r of rows) classes.set(r.id, { name: r.name, code: r.code });
  }

  const seen = new Set<string>();
  for (const { l, row } of kept) {
    const other = { startsAt: new Date(row.starts_at), endsAt: new Date(row.ends_at), branchId: row.branch_id };
    const verdict = teacherConflict({ startsAt: l.s.startsAt, endsAt: l.s.endsAt, branchId: draft.branchId }, other, buffer);
    if (!verdict) continue;
    // Privacy boundary: at another branch the caller sees only that the teacher is busy (no class, room or reason), even the owner.
    const otherBranch = row.branch_id !== draft.branchId;
    let withItem: TeacherClashWith = { kind: "busy" };
    if (!otherBranch) {
      const startsAt = other.startsAt.toISOString();
      const endsAt = other.endsAt.toISOString();
      const cls = row.class_id ? classes.get(row.class_id) : undefined;
      if (row.class_session_id && row.class_id && cls && (row.kind === "teacher" || row.kind === "substitute")) {
        withItem = { kind: "session", classSessionId: row.class_session_id, classId: row.class_id, className: cls.name, classCode: cls.code, startsAt, endsAt, role: row.kind };
      } else if (row.kind === "busy") {
        const booking = bookingsOf.get(l.s.teacherId!)?.find((b) => b.startsAt === startsAt && b.endsAt === endsAt);
        if (booking) withItem = { kind: "booking", roomBookingId: booking.id, purpose: booking.purpose, startsAt, endsAt };
      }
    }
    // The same item can be found twice (a session and its busy slot): one clash per session and item.
    const id = `${l.s.key}|${row.kind}|${row.class_session_id ?? ""}|${other.startsAt.getTime()}|${other.endsAt.getTime()}|${row.branch_id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...base(l), kind: "teacher", severity: "override", teacherId: l.s.teacherId!, otherBranch, travel: verdict.travel, with: withItem });
  }
}

// -------------------------------------------------------------------------------------------
// Teacher availability (#103): a warning

async function unavailableTeachers(tx: Tx, ctx: PermissionContext, draft: ClashDraft, locals: Local[], base: Base, out: Clash[]) {
  const withTeacher = locals.filter((l) => l.s.teacherId);
  if (withTeacher.length === 0) return;
  const dates = withTeacher.map((l) => l.date).sort();
  const rows = await tx
    .select({
      teacherId: teacherAvailability.teacherId,
      weekday: teacherAvailability.weekday,
      kind: teacherAvailability.kind,
      startTime: teacherAvailability.startTime,
      endTime: teacherAvailability.endTime,
      validFrom: teacherAvailability.validFrom,
      validTo: teacherAvailability.validTo,
    })
    .from(teacherAvailability)
    .where(
      and(
        eq(teacherAvailability.tenantId, ctx.tenantId),
        eq(teacherAvailability.branchId, draft.branchId),
        inArray(teacherAvailability.teacherId, uniq(withTeacher.map((l) => l.s.teacherId!))),
        lte(teacherAvailability.validFrom, dates[dates.length - 1]),
        or(isNull(teacherAvailability.validTo), gte(teacherAvailability.validTo, dates[0])),
      ),
    );
  const byTeacher = new Map<string, AvailabilityRow[]>();
  for (const r of rows) {
    const list = byTeacher.get(r.teacherId) ?? [];
    list.push({ weekday: r.weekday, kind: r.kind, startTime: r.startTime, endTime: r.endTime, validFrom: r.validFrom, validTo: r.validTo });
    byTeacher.set(r.teacherId, list);
  }
  for (const l of withTeacher) {
    const reason = availabilityProblem(byTeacher.get(l.s.teacherId!) ?? [], l);
    if (reason) out.push({ ...base(l), kind: "teacher_unavailable", severity: "warning", teacherId: l.s.teacherId!, reason });
  }
}

// -------------------------------------------------------------------------------------------
// Room: sessions and bookings (block)

async function roomClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft, locals: Local[], base: Base, out: Clash[]) {
  const withRoom = locals.filter((l) => l.s.roomId);
  const use = await findRoomUseMany(
    tx,
    ctx,
    withRoom.map((l) => ({ key: l.s.key, roomId: l.s.roomId!, startsAt: l.s.startsAt, endsAt: l.s.endsAt })),
    { classId: draft.classId, sessionIds: draft.excludeSessionIds },
  );
  for (const l of withRoom) {
    for (const item of use.get(l.s.key) ?? []) out.push({ ...base(l), kind: "room", severity: "block", roomId: l.s.roomId!, with: item });
  }
}

// -------------------------------------------------------------------------------------------
// Students: the class's roster on each day (and students being added) against their other places

/** SQL of the students a save puts in the class on each proposed session's local date. */
function rosterCte(tenantId: string, draft: ClashDraft, locals: Local[]) {
  const wanted = sql.join(
    locals.map((l) => sql`(${l.s.key}::text, ${l.s.startsAt.toISOString()}::timestamptz, ${l.s.endsAt.toISOString()}::timestamptz, ${l.date}::date)`),
    sql`, `,
  );
  const added = draft.studentIds?.length ? sql`union select p.key, a.id from p cross join (values ${sql.join(draft.studentIds.map((id) => sql`(${id}::uuid)`), sql`, `)}) as a(id)` : sql``;
  const enrolled = draft.classId
    ? sql`select p.key, e.student_id from p join class_enrolment e on e.tenant_id = ${tenantId} and e.class_id = ${draft.classId}::uuid and e.joined_on <= p.d and (e.left_on is null or e.left_on >= p.d)`
    : sql`select p.key, null::uuid from p where false`;
  return sql`p(key, starts_at, ends_at, d) as (values ${wanted}), roster(key, student_id) as (${enrolled} ${added})`;
}

async function studentClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft, locals: Local[], base: Base, out: Clash[]) {
  // A new class has no roster and nobody is being added: nothing to check (defaults row 224).
  if (!draft.classId && !draft.studentIds?.length) return;
  const dropSessions = draft.excludeSessionIds?.length ? sql` and s.id not in (${uuids(draft.excludeSessionIds)})` : sql``;
  const rows = (await tx.execute(sql`
    with ${rosterCte(ctx.tenantId, draft, locals)}
    select distinct r.key, r.student_id::text as student_id, st.student_code, st.full_name,
           s.id::text as class_session_id, s.class_id::text as class_id, c.name as class_name, c.code as class_code, s.starts_at, s.ends_at
      from roster r
      join p on p.key = r.key
      join class_enrolment e2 on e2.tenant_id = ${ctx.tenantId} and e2.student_id = r.student_id
                             and e2.joined_on <= p.d and (e2.left_on is null or e2.left_on >= p.d)
                             ${draft.classId ? sql`and e2.class_id <> ${draft.classId}::uuid` : sql``}
      join class_session s on s.tenant_id = e2.tenant_id and s.class_id = e2.class_id and s.status <> 'cancelled'
                          and s.starts_at < p.ends_at and s.ends_at > p.starts_at${dropSessions}
      join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
      join student st on st.tenant_id = ${ctx.tenantId} and st.id = r.student_id
  `)) as unknown as {
    key: string;
    student_id: string;
    student_code: string;
    full_name: string;
    class_session_id: string;
    class_id: string;
    class_name: string;
    class_code: string;
    starts_at: Date | string;
    ends_at: Date | string;
  }[];
  const byKey = new Map(locals.map((l) => [l.s.key, l]));
  for (const r of rows) {
    out.push({
      ...base(byKey.get(r.key)!),
      kind: "student",
      severity: "override",
      studentId: r.student_id,
      studentCode: r.student_code,
      fullName: r.full_name,
      with: { classSessionId: r.class_session_id, classId: r.class_id, className: r.class_name, classCode: r.class_code, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at) },
    });
  }
}

// -------------------------------------------------------------------------------------------
// Closed days (warning)

async function closedDays(tx: Tx, ctx: PermissionContext, draft: ClashDraft, locals: Local[], base: Base, out: Clash[]) {
  const dates = locals.map((l) => l.date).sort();
  const rows = await tx
    .select({ branchId: holiday.branchId, name: holiday.name, startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        or(isNull(holiday.branchId), eq(holiday.branchId, draft.branchId)),
        lte(holiday.startDate, dates[dates.length - 1]),
        gte(holiday.endDate, dates[0]),
      ),
    );
  for (const l of locals) {
    // A closure of the whole center is named before one of the branch.
    const hit = rows
      .filter((h) => h.startDate <= l.date && l.date <= h.endDate)
      .sort((a, b) => Number(a.branchId !== null) - Number(b.branchId !== null) || a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name))[0];
    if (hit) out.push({ ...base(l), kind: "closed_day", severity: "warning", holidayName: hit.name, scope: hit.branchId ? "branch" : "center" });
  }
}

// -------------------------------------------------------------------------------------------
// Capacity: the day's roster (plus students being added) against the room and the class maximum

async function capacityClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft, locals: Local[], base: Base, out: Clash[]) {
  if (!draft.classId && !draft.studentIds?.length) return;
  const counts = (await tx.execute(sql`
    with ${rosterCte(ctx.tenantId, draft, locals)}
    select key, count(distinct student_id)::int as n from roster group by key
  `)) as unknown as { key: string; n: number }[];
  const countOf = new Map(counts.map((c) => [c.key, c.n]));
  const roomIds = uniq(locals.filter((l) => l.s.roomId).map((l) => l.s.roomId!));
  const capacities = new Map<string, number>();
  if (roomIds.length > 0) {
    const rows = (await tx.execute(sql`select id::text as id, capacity from room where tenant_id = ${ctx.tenantId} and id in (${uuids(roomIds)})`)) as unknown as { id: string; capacity: number }[];
    for (const r of rows) capacities.set(r.id, r.capacity);
  }
  for (const l of locals) {
    const count = countOf.get(l.s.key) ?? 0;
    if (count === 0) continue;
    const roomCapacity = l.s.roomId ? (capacities.get(l.s.roomId) ?? null) : null;
    const maxStudents = draft.maxStudents ?? null;
    const verdict = capacityClash(count, maxStudents, roomCapacity);
    if (verdict) out.push({ ...base(l), kind: "capacity", severity: verdict.severity, count, maxStudents, roomCapacity });
  }
}
