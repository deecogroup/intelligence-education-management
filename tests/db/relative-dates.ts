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
