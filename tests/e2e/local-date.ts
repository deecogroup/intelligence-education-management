// Calendar days for fixtures, in the center's time zone (the app's "today"), never the UTC day:
// between 00:00 and 07:00 Asia/Ho_Chi_Minh the UTC date is still yesterday (issue #440).
import { addDays } from "../../src/features/classes/plan";
import { fromLocalInput, todayIn } from "../../src/lib/format/date";

export const VN = "Asia/Ho_Chi_Minh";

/** The local date (`YYYY-MM-DD`) `n` days before today in the center's time zone. */
export const localDaysAgo = (n: number, now: Date = new Date()): string => addDays(todayIn(VN, now), -n);

/** The local date `n` days from today in the center's time zone. */
export const localDaysFromNow = (n: number, now: Date = new Date()): string => addDays(todayIn(VN, now), n);

/** The first instant of today in the center's time zone (00:00 local). */
export const localMidnight = (now: Date = new Date()): Date => fromLocalInput(`${todayIn(VN, now)}T00:00`, VN)!;

/**
 * When a lesson that "started `minutes` ago" began, kept on the center's current day: never before 00:00 local.
 * `now - minutes` falls on yesterday's date for the first `minutes` minutes after local midnight, and the app (the
 * absence form, "today's" lists) then no longer sees the lesson as today's. In that window the lesson starts at
 * midnight instead, still in the past.
 */
export const startedTodayAt = (minutes: number, now: Date = new Date()): Date => {
  const at = new Date(now.getTime() - minutes * 60_000);
  const midnight = localMidnight(now);
  return at < midnight ? midnight : at;
};
