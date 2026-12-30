// When a center's weekly owner summary is due (issue #162, ADR 0023 §2). Pure: no I/O, no "server-only", so the
// worker, the tests and the settings screen share it.
import { WEEKDAYS, type Weekday } from "@/lib/settings/registry";

export type WeeklySummarySchedule = { enabled: boolean; weekday: Weekday; minute: number };

type LocalNow = { date: string; weekday: Weekday; minute: number };

/** The calendar day, weekday and minute of the day of `now` in `zone`. */
function localNow(now: Date, zone: string): LocalNow {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number(get("hour")) % 24;
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return { date, weekday: WEEKDAYS[(dow + 6) % 7]!, minute: hour * 60 + Number(get("minute")) };
}

/** `date` (YYYY-MM-DD) moved by `days`, calendar arithmetic only. */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Due when the summary is on, today in the center's zone is the chosen weekday and the local time is at or after the
 * chosen minute. The week is the last whole Monday to Sunday before today, whatever the sending day: its Monday is
 * returned as `weekStart`. A worker that was down catches up later the same day; after midnight the check no longer
 * matches and that week is skipped.
 */
export function weeklySummaryDue(s: WeeklySummarySchedule, now: Date, zone: string): { weekStart: string } | null {
  if (!s.enabled) return null;
  const local = localNow(now, zone);
  if (local.weekday !== s.weekday || local.minute < s.minute) return null;
  // Days since this week's Monday, then back one week: Monday of the week that has just ended.
  const sinceMonday = WEEKDAYS.indexOf(local.weekday);
  return { weekStart: addDays(local.date, -sinceMonday - 7) };
}
