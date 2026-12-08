// Week of a teacher's timetable (issue #40 AC2): Monday to Sunday in the center's time zone,
// chosen with `?week=YYYY-MM-DD` (any day of the week; the page shows that day's week) and
// moved with previous and next links. Pure (no I/O), so it is unit-tested in ./week.test.ts.
import { addDays, localToUtc, mondayOf } from "@/features/classes/plan";
import { todayIn } from "@/lib/format/date";

/** Furthest week the navigation reaches from today, either way (a guard against odd URLs). */
export const MAX_WEEKS_AWAY = 104;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type TimetableWeek = {
  /** Monday `YYYY-MM-DD` (local). */
  start: string;
  /** Sunday `YYYY-MM-DD` (local). */
  end: string;
  /** The seven local dates, Monday first. */
  days: string[];
  /** Monday of the previous and next week, or null past MAX_WEEKS_AWAY. */
  previous: string | null;
  next: string | null;
  /** Today's local date and whether it is in this week. */
  today: string;
  isCurrent: boolean;
  /** UTC bounds of the week: [from, to), local midnight Monday to local midnight next Monday. */
  from: Date;
  to: Date;
};

/** A real calendar date `YYYY-MM-DD`, or null. */
export function parseDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = ISO_DATE.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value ? value : null;
}

const weeksBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / (7 * 86_400_000));

/**
 * The week to show: the week of `param` when it is a valid date not more than MAX_WEEKS_AWAY
 * weeks from today, else the current week (today in `timeZone`).
 */
export function timetableWeek(param: unknown, timeZone: string, now: Date = new Date()): TimetableWeek {
  const today = todayIn(timeZone, now);
  const current = mondayOf(today);
  const asked = parseDate(Array.isArray(param) ? param[0] : param);
  let start = asked ? mondayOf(asked) : current;
  if (Math.abs(weeksBetween(current, start)) > MAX_WEEKS_AWAY) start = current;
  const end = addDays(start, 6);
  const away = weeksBetween(current, start);
  return {
    start,
    end,
    days: Array.from({ length: 7 }, (_, i) => addDays(start, i)),
    previous: away - 1 >= -MAX_WEEKS_AWAY ? addDays(start, -7) : null,
    next: away + 1 <= MAX_WEEKS_AWAY ? addDays(start, 7) : null,
    today,
    isCurrent: start === current,
    from: localToUtc(start, "00:00", timeZone),
    to: localToUtc(addDays(start, 7), "00:00", timeZone),
  };
}

/** UTC bounds of one local day: [from, to). */
export function dayBounds(date: string, timeZone: string): { from: Date; to: Date } {
  return { from: localToUtc(date, "00:00", timeZone), to: localToUtc(addDays(date, 1), "00:00", timeZone) };
}
