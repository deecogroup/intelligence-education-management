// Clash checks (issue #100, defaults rows 12, 24, 35, 41, 222-225). `checkClashes` answers, for a
// proposed set of sessions at one branch, every clash with a severity:
// - `block`: a room used by a session or booking, more students than the room holds;
// - `override`: a teacher clash (also across the center's branches, with the travel buffer) or a
//   student clash; saved only by a role in `schedule.clash_override_roles`, with a reason;
// - `warning`: the teacher's day off or hours, a closed day, more students than the class
//   maximum but within the room.
// Reads only, in the caller's transaction and row security; the number of statements does not
// depend on the number of sessions, nor (`checkClashesMany`, #454) on the number of drafts. Teacher time comes from `app_teacher_timetable` (0086), which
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

/** One proposed session with the draft it belongs to (`uid` is unique across the drafts of one call). */
type Local = {
  uid: string;
  di: number;
  d: ClashDraft;
  excluded: ReadonlySet<string>;
  want: ReadonlySet<ClashKind>;
  s: ProposedSession;
  date: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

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

export type ClashManyOptions = {
  /** Session id -> index of the draft that owns it: a draft sees it only when the owner comes before it (hidden from the owner and every earlier draft). */
  hiddenFrom?: ReadonlyMap<string, number>;
};

/**
 * Checks the proposed sessions of one branch. Owner, branch manager and sales of the branch
 * (defaults row 41); HR, accountant and teacher are refused (`ForbiddenError`). Writes nothing.
 */
export async function checkClashes(tx: Tx, ctx: PermissionContext, draft: ClashDraft): Promise<ClashReport> {
  return (await checkClashesMany(tx, ctx, [draft]))[0];
}

/**
 * The same check for several drafts (each with its own branch, class, exclusions and capacity) in
 * one set of statements: the count does not depend on the number of drafts (#454). One report per
 * draft, equal to what `checkClashes` gives for it alone. With `hiddenFrom`, a draft sees the listed
 * sessions only of the drafts before it: a caller that wrote the sessions of every draft first
 * gets what a one-by-one check, in order, would have found.
 */
export async function checkClashesMany(tx: Tx, ctx: PermissionContext, drafts: readonly ClashDraft[], opts: ClashManyOptions = {}): Promise<ClashReport[]> {
  if (drafts.length === 0) return [];
  for (const draft of drafts) {
    authorize(ctx, "write", "classes", draft.branchId, { entity: { type: "class", id: draft.classId ?? undefined } });
    validate(draft);
  }
  const [settings, timeZone] = await Promise.all([
    getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]),
    tenantZone(tx, ctx.tenantId),
  ]);
  const buffer = settings["schedule.travel_buffer_minutes"];
  const canOverride = (settings["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role);

  const locals: Local[] = drafts.flatMap((d, di) => {
    const excluded = new Set(d.excludeSessionIds ?? []);
    const want = new Set<ClashKind>(d.kinds ?? CLASH_KINDS);
    return d.sessions.map((s, i) => {
      const start = toLocal(s.startsAt, timeZone);
      return { uid: `${di}:${i}`, di, d, excluded, want, s, date: start.date, weekday: start.weekday, startTime: start.time, endTime: toLocal(s.endsAt, timeZone).time };
    });
  });
  const base = (l: Local) => ({ key: l.s.key, date: l.date, startsAt: l.s.startsAt.toISOString(), endsAt: l.s.endsAt.toISOString() });
  const clashes: Clash[][] = drafts.map(() => []);
  const sees = (l: Local, sessionId: string | null | undefined) => {
    if (!sessionId) return true;
    if (l.excluded.has(sessionId)) return false;
    const owner = opts.hiddenFrom?.get(sessionId);
    return owner === undefined || owner < l.di;
  };
  const of = (kind: ClashKind) => locals.filter((l) => l.want.has(kind));

  // One connection: the checks run one after the other.
  await teacherClashes(tx, ctx, of("teacher"), buffer, base, sees, clashes);
  await unavailableTeachers(tx, ctx, of("teacher_unavailable"), base, clashes);
  await roomClashes(tx, ctx, of("room"), base, sees, clashes);
  await studentClashes(tx, ctx, of("student"), base, sees, clashes);
  await closedDays(tx, ctx, of("closed_day"), base, clashes);
  await capacityClashes(tx, ctx, of("capacity"), base, clashes);

  return clashes.map((list) => {
    const sorted = sortClashes(list);
    return { clashes: sorted, ...summarize(sorted, canOverride), travelBufferMinutes: buffer };
  });
}

type Base = (l: Local) => { key: string; date: string; startsAt: string; endsAt: string };
type Sees = (l: Local, sessionId: string | null | undefined) => boolean;

// -------------------------------------------------------------------------------------------
// Teacher: sessions, bookings, leave and busy slots, across the center's branches

async function teacherClashes(tx: Tx, ctx: PermissionContext, locals: Local[], buffer: number, base: Base, sees: Sees, out: Clash[][]) {
  const withTeacher = locals.filter((l) => l.s.teacherId);
  if (withTeacher.length === 0) return;
  // The timetable window of each proposed session is widened by the buffer on both sides, so a
  // slot at another branch less than the buffer away is found; the rules decide the rest.
  const wanted = sql.join(
    withTeacher.map((l) => sql`(${l.uid}::text, ${l.s.teacherId}::uuid, ${l.s.startsAt.toISOString()}::timestamptz, ${l.s.endsAt.toISOString()}::timestamptz)`),
    sql`, `,
  );
  const rows = (await tx.execute(sql`
    with p(key, teacher_id, starts_at, ends_at) as (values ${wanted})
    select p.key, t.kind, t.starts_at, t.ends_at, t.branch_id::text as branch_id,
           t.class_session_id::text as class_session_id, t.class_id::text as class_id, t.status
      from p
      cross join lateral app_teacher_timetable(
        p.teacher_id,
        p.starts_at - make_interval(mins => ${buffer}::int),
        p.ends_at + make_interval(mins => ${buffer}::int)
      ) t
  `)) as unknown as TimetableRow[];
  const byUid = new Map(withTeacher.map((l) => [l.uid, l]));
  const found = rows.map((row) => ({ l: byUid.get(row.key)!, row }));

  // Bookings of each teacher at the proposal's branch, to name a booked slot by its purpose.
  const windows = new Map<string, { teacherId: string; branchId: string; first: number; last: number }>();
  for (const l of withTeacher) {
    const key = `${l.s.teacherId}|${l.d.branchId}`;
    const w = windows.get(key);
    const first = l.s.startsAt.getTime() - buffer * 60_000;
    const last = l.s.endsAt.getTime() + buffer * 60_000;
    windows.set(key, { teacherId: l.s.teacherId!, branchId: l.d.branchId, first: Math.min(w?.first ?? first, first), last: Math.max(w?.last ?? last, last) });
  }
  const bookings = (await tx.execute(sql`
    with w(teacher_id, branch_id, from_at, to_at) as (
      values ${sql.join([...windows.values()].map((w) => sql`(${w.teacherId}::uuid, ${w.branchId}::uuid, ${new Date(w.first).toISOString()}::timestamptz, ${new Date(w.last).toISOString()}::timestamptz)`), sql`, `)}
    )
    select w.teacher_id::text as teacher_id, w.branch_id::text as branch_id, b.id::text as id, b.purpose, b.starts_at, b.ends_at
      from w
      join room_booking b on b.tenant_id = ${ctx.tenantId} and b.teacher_id = w.teacher_id and b.branch_id = w.branch_id and b.status = 'booked'
                         and b.starts_at < w.to_at and b.ends_at > w.from_at
  `)) as unknown as { teacher_id: string; branch_id: string; id: string; purpose: RoomBookingPurpose; starts_at: Date | string; ends_at: Date | string }[];
  const bookingsOf = new Map<string, { id: string; purpose: RoomBookingPurpose; startsAt: string; endsAt: string }[]>();
  for (const b of bookings) {
    const key = `${b.teacher_id}|${b.branch_id}`;
    const list = bookingsOf.get(key) ?? [];
    list.push({ id: b.id, purpose: b.purpose, startsAt: iso(b.starts_at), endsAt: iso(b.ends_at) });
    bookingsOf.set(key, list);
  }

  // Only the rows that really conflict (the timetable window is wider than the buffer rule).
  const clashing = found
    .filter(({ l, row }) => {
      if (row.kind === "replaced" || row.status === "cancelled") return false;
      if (!sees(l, row.class_session_id)) return false;
      return !(l.d.classId && row.class_id === l.d.classId);
    })
    .flatMap(({ l, row }) => {
      const other = { startsAt: new Date(row.starts_at), endsAt: new Date(row.ends_at), branchId: row.branch_id };
      const verdict = teacherConflict({ startsAt: l.s.startsAt, endsAt: l.s.endsAt, branchId: l.d.branchId }, other, buffer);
      return verdict ? [{ l, row, other, verdict }] : [];
    });

  // Class names for the sessions at the proposal's branch that are not the class's own.
  const classIds = uniq(clashing.filter(({ l, row }) => row.class_id && row.branch_id === l.d.branchId).map(({ row }) => row.class_id!));
  const classes = new Map<string, { name: string; code: string }>();
  if (classIds.length > 0) {
    const rows = await tx
      .select({ id: schoolClass.id, name: schoolClass.name, code: schoolClass.code })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), inArray(schoolClass.id, classIds)));
    for (const r of rows) classes.set(r.id, { name: r.name, code: r.code });
  }

  const seen = new Set<string>();
  for (const { l, row, other, verdict } of clashing) {
    // Privacy boundary: at another branch the caller sees only that the teacher is busy (no class, room or reason), even the owner.
    const otherBranch = row.branch_id !== l.d.branchId;
    let withItem: TeacherClashWith = { kind: "busy" };
    if (!otherBranch) {
      const startsAt = other.startsAt.toISOString();
      const endsAt = other.endsAt.toISOString();
      const cls = row.class_id ? classes.get(row.class_id) : undefined;
      if (row.class_session_id && row.class_id && cls && (row.kind === "teacher" || row.kind === "substitute")) {
        withItem = { kind: "session", classSessionId: row.class_session_id, classId: row.class_id, className: cls.name, classCode: cls.code, startsAt, endsAt, role: row.kind };
      } else if (row.kind === "busy") {
        const booking = bookingsOf.get(`${l.s.teacherId}|${l.d.branchId}`)?.find((b) => b.startsAt === startsAt && b.endsAt === endsAt);
        if (booking) withItem = { kind: "booking", roomBookingId: booking.id, purpose: booking.purpose, startsAt, endsAt };
      }
    }
    // The same item can be found twice (a session and its busy slot): one clash per session and item.
    const id = `${l.uid}|${row.kind}|${row.class_session_id ?? ""}|${other.startsAt.getTime()}|${other.endsAt.getTime()}|${row.branch_id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out[l.di].push({ ...base(l), kind: "teacher", severity: "override", teacherId: l.s.teacherId!, otherBranch, travel: verdict.travel, with: withItem });
  }
}

// -------------------------------------------------------------------------------------------
// Teacher availability (#103): a warning

async function unavailableTeachers(tx: Tx, ctx: PermissionContext, locals: Local[], base: Base, out: Clash[][]) {
  const withTeacher = locals.filter((l) => l.s.teacherId);
  if (withTeacher.length === 0) return;
  const dates = withTeacher.map((l) => l.date).sort();
  const rows = await tx
    .select({
      branchId: teacherAvailability.branchId,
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
        inArray(teacherAvailability.branchId, uniq(withTeacher.map((l) => l.d.branchId))),
        inArray(teacherAvailability.teacherId, uniq(withTeacher.map((l) => l.s.teacherId!))),
        lte(teacherAvailability.validFrom, dates[dates.length - 1]),
        or(isNull(teacherAvailability.validTo), gte(teacherAvailability.validTo, dates[0])),
      ),
    );
  const byTeacher = new Map<string, AvailabilityRow[]>();
  for (const r of rows) {
    const key = `${r.branchId}|${r.teacherId}`;
    const list = byTeacher.get(key) ?? [];
    list.push({ weekday: r.weekday, kind: r.kind, startTime: r.startTime, endTime: r.endTime, validFrom: r.validFrom, validTo: r.validTo });
    byTeacher.set(key, list);
  }
  for (const l of withTeacher) {
    const reason = availabilityProblem(byTeacher.get(`${l.d.branchId}|${l.s.teacherId}`) ?? [], l);
    if (reason) out[l.di].push({ ...base(l), kind: "teacher_unavailable", severity: "warning", teacherId: l.s.teacherId!, reason });
  }
}

// -------------------------------------------------------------------------------------------
// Room: sessions and bookings (block)

async function roomClashes(tx: Tx, ctx: PermissionContext, locals: Local[], base: Base, sees: Sees, out: Clash[][]) {
  const withRoom = locals.filter((l) => l.s.roomId);
  const use = await findRoomUseMany(
    tx,
    ctx,
    withRoom.map((l) => ({ key: l.uid, roomId: l.s.roomId!, startsAt: l.s.startsAt, endsAt: l.s.endsAt })),
  );
  for (const l of withRoom) {
    for (const item of use.get(l.uid) ?? []) {
      // The class's own sessions and the sessions a draft does not see are no clash; bookings always are.
      if (item.kind === "session" && ((l.d.classId && item.classId === l.d.classId) || !sees(l, item.id))) continue;
      out[l.di].push({ ...base(l), kind: "room", severity: "block", roomId: l.s.roomId!, with: item });
    }
  }
}

// -------------------------------------------------------------------------------------------
// Students: the class's roster on each day (and students being added) against their other places

/** The locals that have a roster to check: an existing class or students being added (defaults row 224). */
const hasRoster = (l: Local) => Boolean(l.d.classId) || (l.d.studentIds?.length ?? 0) > 0;

/** SQL of the students a save puts in the class on each proposed session's local date. */
function rosterCte(tenantId: string, locals: Local[]) {
  const wanted = sql.join(
    locals.map(
      (l) =>
        sql`(${l.uid}::text, ${l.s.startsAt.toISOString()}::timestamptz, ${l.s.endsAt.toISOString()}::timestamptz, ${l.date}::date, ${l.di}::int, ${l.d.classId ?? null}::uuid)`,
    ),
    sql`, `,
  );
  const drafts = new Map(locals.map((l) => [l.di, l.d]));
  const adds = [...drafts].flatMap(([di, d]) => (d.studentIds ?? []).map((id) => sql`(${di}::int, ${id}::uuid)`));
  const added = adds.length ? sql`union select p.key, a.id from p join (values ${sql.join(adds, sql`, `)}) as a(di, id) on a.di = p.di` : sql``;
  const enrolled = sql`select p.key, e.student_id from p join class_enrolment e on e.tenant_id = ${tenantId} and e.class_id = p.class_id and e.joined_on <= p.d and (e.left_on is null or e.left_on >= p.d)`;
  return sql`p(key, starts_at, ends_at, d, di, class_id) as (values ${wanted}), roster(key, student_id) as (${enrolled} ${added})`;
}

async function studentClashes(tx: Tx, ctx: PermissionContext, all: Local[], base: Base, sees: Sees, out: Clash[][]) {
  // A new class has no roster and nobody is being added: nothing to check (defaults row 224).
  const locals = all.filter(hasRoster);
  if (locals.length === 0) return;
  const rows = (await tx.execute(sql`
    with ${rosterCte(ctx.tenantId, locals)}
    select distinct r.key, r.student_id::text as student_id, st.student_code, st.full_name,
           s.id::text as class_session_id, s.class_id::text as class_id, c.name as class_name, c.code as class_code, s.starts_at, s.ends_at
      from roster r
      join p on p.key = r.key
      join class_enrolment e2 on e2.tenant_id = ${ctx.tenantId} and e2.student_id = r.student_id
                             and e2.joined_on <= p.d and (e2.left_on is null or e2.left_on >= p.d)
                             and (p.class_id is null or e2.class_id <> p.class_id)
      join class_session s on s.tenant_id = e2.tenant_id and s.class_id = e2.class_id and s.status <> 'cancelled'
                          and s.starts_at < p.ends_at and s.ends_at > p.starts_at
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
  const byUid = new Map(locals.map((l) => [l.uid, l]));
  for (const r of rows) {
    const l = byUid.get(r.key)!;
    if (!sees(l, r.class_session_id)) continue;
    out[l.di].push({
      ...base(l),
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

async function closedDays(tx: Tx, ctx: PermissionContext, locals: Local[], base: Base, out: Clash[][]) {
  if (locals.length === 0) return;
  const dates = locals.map((l) => l.date).sort();
  const branchIds = uniq(locals.map((l) => l.d.branchId));
  const rows = await tx
    .select({ branchId: holiday.branchId, name: holiday.name, startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        or(isNull(holiday.branchId), inArray(holiday.branchId, branchIds)),
        lte(holiday.startDate, dates[dates.length - 1]),
        gte(holiday.endDate, dates[0]),
      ),
    );
  for (const l of locals) {
    // A closure of the whole center is named before one of the branch.
    const hit = rows
      .filter((h) => (h.branchId === null || h.branchId === l.d.branchId) && h.startDate <= l.date && l.date <= h.endDate)
      .sort((a, b) => Number(a.branchId !== null) - Number(b.branchId !== null) || a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name))[0];
    if (hit) out[l.di].push({ ...base(l), kind: "closed_day", severity: "warning", holidayName: hit.name, scope: hit.branchId ? "branch" : "center" });
  }
}

// -------------------------------------------------------------------------------------------
// Capacity: the day's roster (plus students being added) against the room and the class maximum

async function capacityClashes(tx: Tx, ctx: PermissionContext, all: Local[], base: Base, out: Clash[][]) {
  const locals = all.filter(hasRoster);
  if (locals.length === 0) return;
  const counts = (await tx.execute(sql`
    with ${rosterCte(ctx.tenantId, locals)}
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
    const count = countOf.get(l.uid) ?? 0;
    if (count === 0) continue;
    const roomCapacity = l.s.roomId ? (capacities.get(l.s.roomId) ?? null) : null;
    const maxStudents = l.d.maxStudents ?? null;
    const verdict = capacityClash(count, maxStudents, roomCapacity, l.d.roomUnchanged === true && (l.d.studentIds?.length ?? 0) === 0);
    if (verdict) out[l.di].push({ ...base(l), kind: "capacity", severity: verdict.severity, count, maxStudents, roomCapacity });
  }
}
