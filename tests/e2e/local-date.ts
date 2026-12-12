// Calendar days for fixtures, in the center's time zone (the app's "today"), never the UTC day:
// between 00:00 and 07:00 Asia/Ho_Chi_Minh the UTC date is still yesterday (issue #440).
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";

export const VN = "Asia/Ho_Chi_Minh";

/** The local date (`YYYY-MM-DD`) `n` days before today in the center's time zone. */
export const localDaysAgo = (n: number, now: Date = new Date()): string => addDays(todayIn(VN, now), -n);

/** The local date `n` days from today in the center's time zone. */
export const localDaysFromNow = (n: number, now: Date = new Date()): string => addDays(todayIn(VN, now), n);
