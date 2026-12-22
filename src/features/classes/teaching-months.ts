import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { authorize } from "@/lib/permissions/map";
import { addMonths, monthBounds } from "@/features/finance-reports/cash-params";
import { tenantTimeZone } from "@/features/teachers/timetable";

// Teaching figures per month and branch for the owner's overview (issue #158, architecture.md "Planned: owner teaching and
// parent figures", defaults rows 391, 392, 394): sessions, places and capacity (fill rate), room minutes (room usage), cancelled
// and substituted sessions. Slice C owns class, class_session, class_enrolment, room, room_booking, holiday and schedule_change,
// so the reads live here; the owner overview only combines them. Authorizes `classes` (the role, then each branch) first and
// reads as the caller under row security. One grouped query per figure group for the whole range (never one per month or branch).
// Nothing here is money, pay or commission. The lists behind the figures (`listTeachingSessions`, `listRoomUsage`) use the same
// SQL fragments, so a list's length equals its figure.

export type Range = { branchIds: string[]; from: string; to: string };

export type TeachingCell = {
  month: string;
  branchId: string;
  /** Sessions of the month that are not cancelled. */
  sessions: number;
  /** Regular places held on the session's day, summed over the sessions. */
  placeSum: number;
  /** The class's maximum, summed over the sessions. */
  capacitySum: number;
  /** Cancelled sessions, closure cancellations left out. */
  cancelled: number;
  /** Sessions cancelled for a closure (reason `center_closed`). */
  cancelledClosure: number;
  substituted: number;
  /** Minutes of sessions with a room plus minutes of room bookings that stand. */
  roomMinutesUsed: number;
  rooms: number;
  openDays: number;
};

export type TeachingMonths = { cells: TeachingCell[] };

export const TEACHING_LIST_PAGE_MAX = 200;

function authorizeClasses(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  authorize(ctx, "read", "classes");
  for (const id of branchIds) authorize(ctx, "read", "classes", id);
}

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

/** The sessions of a range, with their local month and day (cancelled ones included). */
function sessionsOfRange(tenantId: string, ids: SQL, zone: string, startDate: string, endExclusiveDate: string): SQL {
  return sql`select s.id, s.branch_id, s.class_id, s.status, s.room_id, s.teacher_id, s.substitute_teacher_id, s.starts_at, s.ends_at,
                    to_char(s.starts_at at time zone ${zone}::text, 'YYYY-MM') as month,
                    (s.starts_at at time zone ${zone}::text)::date as day
               from class_session s
              where s.tenant_id = ${tenantId}::uuid and s.branch_id = any(${ids})
                and s.starts_at >= ((${startDate}::date)::timestamp at time zone ${zone}::text)
                and s.starts_at < ((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)`;
}

/** Regular places held in the class on the session's local day (paused students keep theirs; make-up and trial places are not counted). Needs the session under the alias `a` (default `ss`). */
const placesOf = (tenantId: string, a = "ss"): SQL => {
  const s = sql.raw(a);
  return sql`(select count(*)::int from class_enrolment ce
               where ce.tenant_id = ${tenantId}::uuid and ce.class_id = ${s}.class_id and ce.tag = 'regular'
                 and ce.joined_on <= ${s}.day and (ce.left_on is null or ce.left_on >= ${s}.day))`;
};

/** True when the latest `cancelled` schedule change of the session names a closure (`center_closed`). Needs the session as `ss`. */
const cancelledForClosure = (tenantId: string, a = "ss"): SQL =>
  sql`coalesce((select sc.reason_code = 'center_closed' from schedule_change sc
                 where sc.tenant_id = ${tenantId}::uuid and sc.class_session_id = ${sql.raw(a)}.id and sc.kind = 'cancelled'
                 order by sc.changed_at desc, sc.seq desc limit 1), false)`;

/**
 * Per month and branch, for the owner's teaching overview (defaults rows 391, 392, 394); see the types for each count. Four grouped
 * queries for the range. Every month of the range and every branch asked for has a cell (zeros when nothing happened).
 */
export async function getTeachingMonths(tx: Tx, ctx: StaffContext, q: Range): Promise<TeachingMonths> {
  authorizeClasses(ctx, q.branchIds);
  if (q.branchIds.length === 0) return { cells: [] };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const ids = uuidArray(q.branchIds);
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const months = sql`select to_char(d, 'YYYY-MM') as month, d::date as first_day, (d + interval '1 month')::date as next_first,
                            (d::timestamp at time zone ${zone}::text) as first_ts, ((d + interval '1 month')::timestamp at time zone ${zone}::text) as next_ts
                       from generate_series(${`${q.from}-01`}::timestamp, ${`${q.to}-01`}::timestamp, interval '1 month') d`;
  const [sessions, bookings, rooms] = await Promise.all([
    run<{ month: string; branch_id: string; sessions: number; places: number; capacity: number; cancelled: number; closure: number; substituted: number; minutes: number }>(
      tx,
      sql`select ss.month, ss.branch_id,
                 (count(*) filter (where ss.status <> 'cancelled'))::int as sessions,
                 coalesce(sum(pl.n) filter (where ss.status <> 'cancelled'), 0)::int as places,
                 coalesce(sum(c.max_students) filter (where ss.status <> 'cancelled'), 0)::int as capacity,
                 (count(*) filter (where ss.status = 'cancelled' and not ss.closure))::int as cancelled,
                 (count(*) filter (where ss.status = 'cancelled' and ss.closure))::int as closure,
                 (count(*) filter (where ss.status <> 'cancelled' and ss.substitute_teacher_id is not null))::int as substituted,
                 coalesce(sum(extract(epoch from ss.ends_at - ss.starts_at) / 60) filter (where ss.status <> 'cancelled' and ss.room_id is not null), 0)::int as minutes
            from (select x.*, case when x.status = 'cancelled' then ${cancelledForClosure(ctx.tenantId, "x")} else false end as closure
                    from (${sessionsOfRange(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) x) ss
            join class c on c.tenant_id = ${ctx.tenantId}::uuid and c.id = ss.class_id
            left join lateral (select ${placesOf(ctx.tenantId)} as n where ss.status <> 'cancelled') pl on true
           group by ss.month, ss.branch_id`,
    ),
    run<{ month: string; branch_id: string; minutes: number }>(
      tx,
      sql`select to_char(rb.starts_at at time zone ${zone}::text, 'YYYY-MM') as month, rb.branch_id,
                 coalesce(sum(extract(epoch from rb.ends_at - rb.starts_at) / 60), 0)::int as minutes
            from room_booking rb
           where rb.tenant_id = ${ctx.tenantId}::uuid and rb.branch_id = any(${ids}) and rb.status = 'booked'
             and rb.starts_at >= ((${startDate}::date)::timestamp at time zone ${zone}::text)
             and rb.starts_at < ((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)
           group by 1, 2`,
    ),
    run<{ month: string; branch_id: string; rooms: number; open_days: number }>(
      tx,
      sql`select m.month, b.id as branch_id,
                 (select count(*) from room r
                   where r.tenant_id = ${ctx.tenantId}::uuid and r.branch_id = b.id
                     and (r.is_active or ${roomUsedIn(ctx.tenantId, sql`r.id`, sql`m.first_ts`, sql`m.next_ts`)}))::int as rooms,
                 (select count(*) from generate_series(m.first_day, m.next_first - 1, interval '1 day') d
                   where not exists (select 1 from holiday h
                                      where h.tenant_id = ${ctx.tenantId}::uuid and (h.branch_id = b.id or h.branch_id is null)
                                        and d::date between h.start_date and h.end_date))::int as open_days
            from (${months}) m
           cross join branch b
           where b.tenant_id = ${ctx.tenantId}::uuid and b.id = any(${ids})`,
    ),
  ]);
  const cells = new Map<string, TeachingCell>();
  const cell = (month: string, branchId: string) => {
    const key = `${month}|${branchId}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { month, branchId, sessions: 0, placeSum: 0, capacitySum: 0, cancelled: 0, cancelledClosure: 0, substituted: 0, roomMinutesUsed: 0, rooms: 0, openDays: 0 }));
    return c;
  };
  for (const r of rooms) {
    const c = cell(r.month, r.branch_id);
    c.rooms = r.rooms;
    c.openDays = r.open_days;
  }
  for (const r of sessions) {
    const c = cell(r.month, r.branch_id);
    c.sessions = r.sessions;
    c.placeSum = r.places;
    c.capacitySum = r.capacity;
    c.cancelled = r.cancelled;
    c.cancelledClosure = r.closure;
    c.substituted = r.substituted;
    c.roomMinutesUsed += r.minutes;
  }
  for (const r of bookings) cell(r.month, r.branch_id).roomMinutesUsed += r.minutes;
  return { cells: [...cells.values()].sort((a, b) => a.month.localeCompare(b.month) || a.branchId.localeCompare(b.branchId)) };
}

/** A room that stands in a session (not cancelled) or a booking (booked) that starts in `[first, next)`. */
function roomUsedIn(tenant: string, roomId: SQL, first: SQL, next: SQL): SQL {
  return sql`(exists (select 1 from class_session s where s.tenant_id = ${tenant}::uuid and s.room_id = ${roomId} and s.status <> 'cancelled' and s.starts_at >= ${first} and s.starts_at < ${next})
              or exists (select 1 from room_booking b where b.tenant_id = ${tenant}::uuid and b.room_id = ${roomId} and b.status = 'booked' and b.starts_at >= ${first} and b.starts_at < ${next}))`;
}

// ---- The lists behind the figures ----------------------------------------------------------------------------------------

export type TeachingSessionKind = "sessions" | "cancelled" | "substituted";
export type TeachingSessionQuery = { branchIds: string[]; month: string; kind: TeachingSessionKind; report?: "late" };
export type TeachingSessionItem = {
  sessionId: string;
  classId: string;
  classCode: string;
  className: string;
  branchId: string;
  branchName: string;
  /** Local date `YYYY-MM-DD` and times `HH:MM`. */
  date: string;
  startTime: string;
  endTime: string;
  roomName: string | null;
  teacherName: string | null;
  substitute: boolean;
  cancelled: boolean;
  /** A cancelled session cancelled for a closure (counted apart from the cancelled figure). */
  closure: boolean;
  places: number;
  capacity: number;
  marks: number;
  attended: number;
  /** `yes`: the lesson report was first saved on the session's day; `no`: the day is over and it was not; `notDue`: the day is not over. */
  reportSameDay: "yes" | "no" | "notDue";
};

/**
 * The sessions behind a figure of one month (same rules as getTeachingMonths and getCareMonths, so the list's length equals the
 * figure), at most `max`; `truncated` says there were more. No student names. `report: "late"` = sessions whose day is over without a
 * same-day lesson report (the figure "lesson reports the same day"). `cancelled` includes closure cancellations (marked).
 */
export async function listTeachingSessions(tx: Tx, ctx: StaffContext, q: TeachingSessionQuery, max: number = TEACHING_LIST_PAGE_MAX, now: Date = new Date()): Promise<{ items: TeachingSessionItem[]; truncated: boolean }> {
  authorizeClasses(ctx, q.branchIds);
  if (q.branchIds.length === 0) return { items: [], truncated: false };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const today = todayIn(zone, now);
  const ids = uuidArray(q.branchIds);
  const { startDate, endExclusiveDate } = monthBounds(q.month, q.month);
  const where =
    q.kind === "cancelled" ? sql`ss.status = 'cancelled'` : q.kind === "substituted" ? sql`ss.status <> 'cancelled' and ss.substitute_teacher_id is not null` : sql`ss.status <> 'cancelled'`;
  const late = q.kind === "sessions" && q.report === "late" ? sql`and ss.day < ${today}::date and not same_day` : sql``;
  const rows = await run<{
    id: string; class_id: string; code: string; class_name: string; branch_id: string; branch_name: string; date: string; start_time: string; end_time: string;
    room_name: string | null; teacher_name: string | null; substitute: boolean; cancelled: boolean; closure: boolean; places: number; capacity: number; marks: number; attended: number; same_day: boolean; day_over: boolean;
  }>(
    tx,
    sql`select * from (
          select ss.id, ss.class_id, c.code, c.name as class_name, ss.branch_id, b.name as branch_name,
                 to_char(ss.day, 'YYYY-MM-DD') as date,
                 to_char(ss.starts_at at time zone ${zone}::text, 'HH24:MI') as start_time, to_char(ss.ends_at at time zone ${zone}::text, 'HH24:MI') as end_time,
                 r.name as room_name, t.full_name as teacher_name, (ss.substitute_teacher_id is not null) as substitute, (ss.status = 'cancelled') as cancelled,
                 (ss.status = 'cancelled' and ${cancelledForClosure(ctx.tenantId)}) as closure,
                 ${placesOf(ctx.tenantId)} as places, c.max_students as capacity, ss.starts_at,
                 (select count(*)::int from attendance a join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
                   where a.tenant_id = ${ctx.tenantId}::uuid and a.class_session_id = ss.id and ce.tag in ('regular', 'makeup')) as marks,
                 (select count(*)::int from attendance a join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
                   where a.tenant_id = ${ctx.tenantId}::uuid and a.class_session_id = ss.id and ce.tag in ('regular', 'makeup') and a.status in ('present', 'late')) as attended,
                 coalesce((select (lr.created_at at time zone ${zone}::text)::date = ss.day from lesson_report lr where lr.tenant_id = ${ctx.tenantId}::uuid and lr.class_session_id = ss.id), false) as same_day,
                 (ss.day < ${today}::date) as day_over, ss.day
            from (${sessionsOfRange(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) ss
            join class c on c.tenant_id = ${ctx.tenantId}::uuid and c.id = ss.class_id
            join branch b on b.tenant_id = ${ctx.tenantId}::uuid and b.id = ss.branch_id
            left join room r on r.tenant_id = ${ctx.tenantId}::uuid and r.id = ss.room_id
            left join teacher t on t.tenant_id = ${ctx.tenantId}::uuid and t.id = coalesce(ss.substitute_teacher_id, ss.teacher_id)
           where ${where}) ss
         where true ${late}
         order by ss.starts_at, ss.code, ss.id
         limit ${max + 1}`,
  );
  return {
    items: rows.slice(0, max).map(
      (r): TeachingSessionItem => ({
        sessionId: r.id,
        classId: r.class_id,
        classCode: r.code,
        className: r.class_name,
        branchId: r.branch_id,
        branchName: r.branch_name,
        date: r.date,
        startTime: r.start_time,
        endTime: r.end_time,
        roomName: r.room_name,
        teacherName: r.teacher_name,
        substitute: r.substitute,
        cancelled: r.cancelled,
        closure: r.closure,
        places: r.places,
        capacity: r.capacity,
        marks: r.marks,
        attended: r.attended,
        reportSameDay: r.same_day ? "yes" : r.day_over ? "no" : "notDue",
      }),
    ),
    truncated: rows.length > max,
  };
}

export type RoomUsageQuery = { branchIds: string[]; month: string; openHoursPerWeek: number };
export type RoomUsageItem = { roomId: string; roomName: string; branchId: string; branchName: string; minutesUsed: number; minutesOpen: number; openDays: number };

/** One row per room of the month (rooms active today plus inactive ones used in the month): minutes used and open, as in getTeachingMonths. */
export async function listRoomUsage(tx: Tx, ctx: StaffContext, q: RoomUsageQuery): Promise<{ items: RoomUsageItem[] }> {
  authorizeClasses(ctx, q.branchIds);
  if (q.branchIds.length === 0) return { items: [] };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const ids = uuidArray(q.branchIds);
  const first = `${q.month}-01`;
  const next = `${addMonths(q.month, 1)}-01`;
  const rows = await run<{ room_id: string; room_name: string; branch_id: string; branch_name: string; used: number; open_days: number }>(
    tx,
    sql`select r.id as room_id, r.name as room_name, b.id as branch_id, b.name as branch_name,
               (coalesce((select sum(extract(epoch from s.ends_at - s.starts_at) / 60) from class_session s
                           where s.tenant_id = ${ctx.tenantId}::uuid and s.room_id = r.id and s.status <> 'cancelled'
                             and s.starts_at >= ${first}::date::timestamp at time zone ${zone}::text and s.starts_at < ${next}::date::timestamp at time zone ${zone}::text), 0)
                + coalesce((select sum(extract(epoch from rb.ends_at - rb.starts_at) / 60) from room_booking rb
                             where rb.tenant_id = ${ctx.tenantId}::uuid and rb.room_id = r.id and rb.status = 'booked'
                               and rb.starts_at >= ${first}::date::timestamp at time zone ${zone}::text and rb.starts_at < ${next}::date::timestamp at time zone ${zone}::text), 0))::int as used,
               (select count(*) from generate_series(${first}::date, ${next}::date - 1, interval '1 day') d
                 where not exists (select 1 from holiday h
                                    where h.tenant_id = ${ctx.tenantId}::uuid and (h.branch_id = b.id or h.branch_id is null) and d::date between h.start_date and h.end_date))::int as open_days
          from room r
          join branch b on b.tenant_id = r.tenant_id and b.id = r.branch_id
         where r.tenant_id = ${ctx.tenantId}::uuid and r.branch_id = any(${ids})
           and (r.is_active or ${roomUsedIn(ctx.tenantId, sql`r.id`, sql`(${first}::date::timestamp at time zone ${zone}::text)`, sql`(${next}::date::timestamp at time zone ${zone}::text)`)})
         order by b.name, r.name, r.id`,
  );
  return {
    items: rows.map((r) => ({
      roomId: r.room_id,
      roomName: r.room_name,
      branchId: r.branch_id,
      branchName: r.branch_name,
      minutesUsed: r.used,
      openDays: r.open_days,
      minutesOpen: Math.round((r.open_days * q.openHoursPerWeek * 60) / 7),
    })),
  };
}
