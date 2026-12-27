// Session planning for a class (issue #38): which local dates and times a class meets, given
// its weekly pattern, start date, course length and the closed days. Pure (no I/O), so the
// rules are unit-tested here and ./sessions.ts only reads and writes the database.
//
// - Session-based course of N sessions: N sessions on pattern slots from the start date (AC1).
// - Month-based course of M months: as many sessions as there are pattern slots from the start
//   date up to the day before the same date M months later (AC2). When that date does not exist
//   (31 January + 1 month), the period runs to the last day of that month.
// - A pattern day inside a closure of the whole center (branch NULL) or of the class's branch is
//   skipped and the walk continues, so the count stays and the end date moves (AC3, defaults
//   rows 20 and 28: closed days are pushed to the end for month-based courses too). Closures of
//   other branches are ignored (AC4).
// - Pattern times are local wall-clock times in the slot's IANA zone; `startsAt`/`endsAt` are
//   the UTC instants (AC5), the same as Postgres `(date + time) AT TIME ZONE zone`.
// - `kept` describes sessions that stay as they are (taught ones and ones with attendance, AC7):
//   the plan only adds the sessions still missing, after the last kept one, numbered with the
//   numbers 1 .. N the kept ones do not use, in order: kept.count + 1 .. N when the kept ones
//   are 1 .. kept.count, and never a number above N, a gap or a duplicate.
import { sortSlots, toHhMm, type Slot } from "./pattern";

export type CourseLength = { unit: "sessions"; count: number } | { unit: "months"; months: number };
/** A closed period: local dates, both included; `branchId` null = the whole center. */
export type Closure = { branchId: string | null; startDate: string; endDate: string };
export type PlanSlot = Slot & { timeZone: string };
/** Sessions that stay as they are. */
export type KeptSessions = { count: number; lastStartsAt: Date; /** Their numbers (default 1 .. count). */ sequenceNos?: readonly number[] };

export type PlannedSession = {
  sequenceNo: number;
  /** Local date `YYYY-MM-DD`. */
  date: string;
  /** ISO weekday, 1 = Monday. */
  weekday: number;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
};

export type SessionPlan = {
  sessions: PlannedSession[];
  /** Sessions the course has in all (kept ones included). */
  total: number;
  /** Pattern days skipped because they were closed (only days the walk needed). */
  closedDaysSkipped: number;
};

/** Longest walk: no class plans further than this many days ahead (a guard, not a rule). */
export const MAX_PLAN_DAYS = 366 * 10;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(date: string): [number, number, number] {
  const m = ISO_DATE.exec(date);
  if (!m) throw new Error(`not a date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** `date` plus `days` calendar days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = parts(date);
  return fromUtc(Date.UTC(y, m - 1, d + days));
}

/** ISO weekday of a calendar date (1 = Monday ... 7 = Sunday). */
export function isoWeekday(date: string): number {
  const [y, m, d] = parts(date);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
}

/**
 * Last day of a period of `months` months from `start`: the day before the same date `months`
 * later, or the last day of that month when the date does not exist there.
 */
export function monthPeriodEnd(start: string, months: number): string {
  const [y, m, d] = parts(start);
  const lastOfTarget = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  if (d > lastOfTarget) return fromUtc(Date.UTC(y, m - 1 + months + 1, 0));
  return fromUtc(Date.UTC(y, m - 1 + months, d - 1));
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string) {
  let f = FORMATTERS.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    FORMATTERS.set(timeZone, f);
  }
  return f;
}

/** Wall-clock fields of an instant in `timeZone`. */
function wallClock(instant: number, timeZone: string) {
  const p = Object.fromEntries(formatter(timeZone).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}

/** Offset of `timeZone` from UTC at an instant, in milliseconds (east positive). */
function offsetAt(instant: number, timeZone: string): number {
  const w = wallClock(instant, timeZone);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(instant / 1000) * 1000;
}

/**
 * The UTC instant of local `date` `time` (`HH:mm`) in `timeZone`, as Postgres
 * `(date + time) AT TIME ZONE timeZone`: a time that occurs twice (clocks go back) is read in
 * standard time (the later instant); a time skipped by clocks going forward is read with the
 * offset before the change. Asia/Ho_Chi_Minh has no daylight saving: always UTC+7.
 */
export function localToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = parts(date);
  const [hh, mm] = toHhMm(time).split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  // Offsets a day either side of the wall time cover any transition in between.
  const before = offsetAt(wall - 86_400_000, timeZone);
  const after = offsetAt(wall + 86_400_000, timeZone);
  if (before === after) return new Date(wall - before);
  const withAfter = wall - after;
  const withBefore = wall - before;
  const validAfter = offsetAt(withAfter, timeZone) === after;
  const validBefore = offsetAt(withBefore, timeZone) === before;
  if (validAfter && validBefore) {
    // Ambiguous (clocks went back): Postgres takes the standard-time (smaller) offset.
    return new Date(Math.max(withAfter, withBefore));
  }
  if (validAfter) return new Date(withAfter);
  if (validBefore) return new Date(withBefore);
  // Skipped (clocks went forward): Postgres reads it with the offset before the change.
  return new Date(withBefore);
}

/** Local date `YYYY-MM-DD`, ISO weekday and `HH:mm` of an instant in `timeZone`. */
export function toLocal(instant: Date, timeZone: string): { date: string; weekday: number; time: string } {
  const w = wallClock(instant.getTime(), timeZone);
  const date = `${String(w.y).padStart(4, "0")}-${String(w.m).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
  return { date, weekday: isoWeekday(date), time: `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}` };
}

/** Pattern slots from `start` to `end` (both included), closed days counted too. */
function slotsBetween(start: string, end: string, slots: readonly Slot[]): number {
  if (end < start) return 0;
  const perWeekday = new Map<number, number>();
  for (const s of slots) perWeekday.set(s.weekday, (perWeekday.get(s.weekday) ?? 0) + 1);
  let n = 0;
  for (let day = start; day <= end; day = addDays(day, 1)) n += perWeekday.get(isoWeekday(day)) ?? 0;
  return n;
}

/** Sessions the course has in all: N, or the slots of the months sold. */
export function totalSessions(startDate: string, slots: readonly Slot[], length: CourseLength): number {
  return length.unit === "sessions" ? length.count : slotsBetween(startDate, monthPeriodEnd(startDate, length.months), slots);
}

/** Plans the sessions of a class still missing after `kept` (none: all of them). */
export function planSessions(input: {
  startDate: string;
  slots: readonly PlanSlot[];
  length: CourseLength;
  branchId: string;
  closures: readonly Closure[];
  kept?: KeptSessions | null;
  /** First local date the walk looks at (a class imported while running, #177); the course length still counts from startDate. */
  from?: string | null;
}): SessionPlan {
  const size = input.length.unit === "months" ? input.length.months : input.length.count;
  // Never "plan" a class with no sessions silently: the course lacks its length.
  if (!Number.isInteger(size) || size < 1) throw new Error(`session plan: the course has no ${input.length.unit === "months" ? "month" : "session"} count`);
  const slots = sortSlots(input.slots);
  const total = totalSessions(input.startDate, slots, input.length);
  const kept = input.kept ?? null;
  const missing = Math.max(0, total - (kept?.count ?? 0));
  const closures = input.closures.filter((c) => c.branchId === null || c.branchId === input.branchId);
  const closed = (day: string) => closures.some((c) => c.startDate <= day && day <= c.endDate);
  const byWeekday = new Map<number, PlanSlot[]>();
  for (const s of slots) byWeekday.set(s.weekday, [...(byWeekday.get(s.weekday) ?? []), s]);

  const sessions: PlannedSession[] = [];
  let closedDaysSkipped = 0;
  const used = new Set(kept ? (kept.sequenceNos ?? Array.from({ length: kept.count }, (_, i) => i + 1)) : []);
  let free = 0;
  const nextNumber = () => {
    do free++;
    while (used.has(free));
    return free;
  };
  let day = input.from && input.from > input.startDate ? input.from : input.startDate;
  for (let walked = 0; sessions.length < missing; walked++, day = addDays(day, 1)) {
    if (walked > MAX_PLAN_DAYS) throw new Error("session plan does not end: the pattern has no open day");
    const weekday = isoWeekday(day);
    const candidates = (byWeekday.get(weekday) ?? [])
      .map((s) => ({ s, startsAt: localToUtc(day, s.startTime, s.timeZone) }))
      .filter((c) => !kept || c.startsAt.getTime() > kept.lastStartsAt.getTime());
    if (candidates.length === 0) continue;
    if (closed(day)) {
      closedDaysSkipped++;
      continue;
    }
    for (const { s, startsAt } of candidates) {
      if (sessions.length >= missing) break;
      sessions.push({
        sequenceNo: nextNumber(),
        date: day,
        weekday,
        startTime: toHhMm(s.startTime),
        endTime: toHhMm(s.endTime),
        startsAt,
        endsAt: localToUtc(day, s.endTime, s.timeZone),
      });
    }
  }
  return { sessions, total, closedDaysSkipped };
}

/**
 * The slot of a replacement session (#101, defaults row 242): the first weekly-pattern slot that
 * starts strictly after `after` (the start of the class's last session that is not cancelled),
 * skipping days closed for the center or the class's branch (as `planSessions`, rows 20 and 28)
 * and starts that a session of the class already has (`taken`: a cancelled session keeps its
 * start, and the class has one session per start instant). Null when the pattern has no slot.
 */
export function replacementSlot(input: {
  after: Date;
  slots: readonly PlanSlot[];
  branchId: string;
  closures: readonly Closure[];
  taken?: readonly Date[];
}): { date: string; weekday: number; startTime: string; endTime: string; startsAt: Date; endsAt: Date } | null {
  if (input.slots.length === 0) return null;
  const slots = sortSlots(input.slots);
  const closures = input.closures.filter((c) => c.branchId === null || c.branchId === input.branchId);
  const closed = (day: string) => closures.some((c) => c.startDate <= day && day <= c.endDate);
  const taken = new Set((input.taken ?? []).map((d) => d.getTime()));
  let day = toLocal(input.after, slots[0].timeZone).date;
  for (let walked = 0; walked <= MAX_PLAN_DAYS; walked++, day = addDays(day, 1)) {
    const weekday = isoWeekday(day);
    const todays = slots.filter((x) => x.weekday === weekday);
    if (todays.length === 0 || closed(day)) continue;
    for (const slot of todays) {
      const startsAt = localToUtc(day, slot.startTime, slot.timeZone);
      if (startsAt.getTime() <= input.after.getTime() || taken.has(startsAt.getTime())) continue;
      return {
        date: day,
        weekday,
        startTime: toHhMm(slot.startTime),
        endTime: toHhMm(slot.endTime),
        startsAt,
        endsAt: localToUtc(day, slot.endTime, slot.timeZone),
      };
    }
  }
  return null;
}

/** Monday of the week (weeks start on Monday) that contains `date`. */
export function mondayOf(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/**
 * The week the class calendar opens on (#38 AC6): the week of today while the class runs,
 * else the week of the next session, else the week of the last one. Null without sessions.
 */
export function initialWeek(sessionDates: readonly string[], today: string): string | null {
  if (sessionDates.length === 0) return null;
  const sorted = [...sessionDates].sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first <= today && today <= last) return mondayOf(today);
  return mondayOf(sorted.find((d) => d >= today) ?? last);
}
