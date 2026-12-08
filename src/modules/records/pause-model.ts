import type { BillingUnit } from "@/db";

// The date rules of a paused enrolment, pure (issue #123; defaults rows 117, 136, 137; architecture.md
// "Migrated: pause effects"). Nothing here touches the database.
//
// - Sold by sessions: nothing is used while paused, so the sessions left stay as they are; there is
//   no end date to move.
// - Sold by months: the planned end = start + the course's months - 1 day, plus the paused days of
//   the active pauses when the setting `pauses.extend_month_courses` is on. A stored end date (from
//   an import or a staff edit) of an active enrolment is shifted the same way, for display only:
//   `enrolment.end_date` is never written by a pause. A finished enrolment keeps its stored end.
// - Payment due dates never move (row 137).

export type PausePeriod = { startsOn: string; endsOn: string };

const DAY_MS = 86_400_000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whole days since 1970-01-01 of a `YYYY-MM-DD` date. */
export function dayNumberOf(date: string): number {
  const m = ISO.exec(date);
  if (!m) throw new RangeError(`not a calendar date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

/** The `YYYY-MM-DD` date `n` days after `date` (before it when negative). */
export function addDays(date: string, n: number): string {
  return new Date((dayNumberOf(date) + n) * DAY_MS).toISOString().slice(0, 10);
}

/** Days from `from` to `to`, both included. */
export function pauseLengthDays(from: string, to: string): number {
  return dayNumberOf(to) - dayNumberOf(from) + 1;
}

/** `date` plus whole months, the day clamped to the month's length (Postgres: Jan 31 + 1 month = Feb 28/29). */
export function addMonths(date: string, months: number): string {
  const m = ISO.exec(date);
  if (!m) throw new RangeError(`not a calendar date: ${date}`);
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(Number(m[3]), last);
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The last day of a course sold by months starting on `startDate`: start + months - 1 day. */
export function monthCourseLastDay(startDate: string, monthCount: number): string {
  return addDays(addMonths(startDate, monthCount), -1);
}

/** Paused days of the pauses given (they never overlap, so the lengths add up). */
export function pausedDays(pauses: readonly PausePeriod[]): number {
  return pauses.reduce((n, p) => n + pauseLengthDays(p.startsOn, p.endsOn), 0);
}

/**
 * The pauses the earned-tuition and refund rules count (rows 127, 137): every active pause for a
 * course sold by sessions or when the setting is on; none for a course sold by months when it is
 * off (paused days then count as used).
 */
export function pausesForMoneyRules<T extends PausePeriod>(billingUnit: BillingUnit, pauses: readonly T[], extendMonthCourses: boolean): T[] {
  return billingUnit === "months" && !extendMonthCourses ? [] : [...pauses];
}

export type PlannedEndInput = {
  billingUnit: BillingUnit;
  status: string;
  startDate: string;
  monthCount: number | null;
  /** enrolment.end_date: an imported or edited end date; null = not stored. */
  storedEndDate: string | null;
  /** Active pauses of the enrolment. */
  pauses: readonly PausePeriod[];
  /** Setting `pauses.extend_month_courses`. */
  extendMonthCourses: boolean;
};

/**
 * The planned end of a course sold by months, or null when there is none to show (sold by sessions,
 * or no month count and no stored date). Only an active enrolment is shifted by its pauses.
 */
export function plannedEndDate(input: PlannedEndInput): string | null {
  if (input.billingUnit !== "months") return input.storedEndDate;
  const base = input.storedEndDate ?? (input.monthCount && input.monthCount > 0 ? monthCourseLastDay(input.startDate, input.monthCount) : null);
  if (base === null) return null;
  if (input.status !== "active" || !input.extendMonthCourses) return base;
  return addDays(base, pausedDays(input.pauses));
}

/** Sessions left to keep frozen: purchased - used - given back, never below 0 (the refund rule's count, row 127). */
export function sessionsLeftOf(input: { purchased: number; attended: number; expiredCredits: number; returned: number }): number {
  const used = Math.min(input.attended + input.expiredCredits, input.purchased);
  return Math.max(input.purchased - used - input.returned, 0);
}
