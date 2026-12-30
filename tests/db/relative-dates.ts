/**
 * Dates relative to today for DB tests. The seed is fixed in time, but the app refuses an enrolment
 * start date more than a year from today, and promotions, vouchers and periods are compared with
 * today, so a test must not hard-code a calendar date for "a start date" or "this month".
 */
import { todayIn } from "@/lib/format/date";

const TZ = "Asia/Ho_Chi_Minh";

/** `YYYY-MM-DD` of the center's today plus `days` (negative: before). */
export function dateFromToday(days: number): string {
  const today = todayIn(TZ);
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A usable enrolment start date: a few weeks from today (the tests formerly used a fixed 2027-01-04). */
export const ENROLMENT_START = dateFromToday(30);

/** `YYYY-MM-DD` of the center's today (Asia/Ho_Chi_Minh), not the UTC date: they differ from 17:00 to 24:00 UTC. */
export const centerToday = (): string => todayIn(TZ);

/** `YYYY-MM` of the center's current month. Between 17:00 and 24:00 UTC on a month's last day this is already the next month. */
export const centerMonth = (): string => centerToday().slice(0, 7);

/** The center's current calendar year (the year a receipt number is cut in). */
export const centerYear = (): number => Number(centerToday().slice(0, 4));
