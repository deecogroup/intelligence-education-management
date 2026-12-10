// Pure rules of teacher leave requests (issue #104): what a range must look like, how the parts of
// a request add up to one status, and when a leave has started. No I/O; ./service.ts reads and writes.
import { addDays, localToUtc } from "@/features/classes/plan";
import { parseDate } from "@/features/teachers/week";
import {
  DEFAULT_COVER_DAYS,
  MAX_COVER_DAYS,
  MAX_DAYS_AHEAD,
  MAX_DAYS_BACK,
  type LeaveOverallStatus,
  type LeavePartViewStatus,
  type LeaveRange,
} from "./types";

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The first problem of a range, or null. `today` is the tenant's local date. Rules: both days are
 * real dates, the first is not before today - 30 days (a late sick note), the last is not before
 * the first and at most 365 days after it; times are `HH:MM`, the end time is never `00:00` (null
 * means "to the end of the day"); on a one-day leave with both times the end is after the start.
 */
export function validateLeaveRange(r: LeaveRange, today: string): null | { field: keyof LeaveRange; code: "validation.invalid" } {
  const bad = (field: keyof LeaveRange) => ({ field, code: "validation.invalid" as const });
  const from = parseDate(r.startsOn);
  if (!from || from < addDays(today, -MAX_DAYS_BACK)) return bad("startsOn");
  const to = parseDate(r.endsOn);
  if (!to || to < from || to > addDays(from, MAX_DAYS_AHEAD)) return bad("endsOn");
  if (r.startsTime !== null && !TIME_PATTERN.test(r.startsTime)) return bad("startsTime");
  if (r.endsTime !== null && (!TIME_PATTERN.test(r.endsTime) || r.endsTime === "00:00")) return bad("endsTime");
  if (from === to && r.startsTime !== null && r.endsTime !== null && r.endsTime <= r.startsTime) return bad("endsTime");
  return null;
}

/**
 * One status for the whole request: withdrawn if the request is; else pending if any part is
 * pending; approved if all are approved; declined if all are declined; otherwise partly approved.
 * (#105 AC5 uses the same function.) A request always has at least one part; none reads as pending.
 */
export function leaveOverallStatus(
  requestStatus: "active" | "withdrawn",
  parts: readonly ("pending" | "approved" | "declined")[],
): LeaveOverallStatus {
  if (requestStatus === "withdrawn") return "withdrawn";
  if (parts.length === 0 || parts.includes("pending")) return "pending";
  if (parts.every((p) => p === "approved")) return "approved";
  if (parts.every((p) => p === "declined")) return "declined";
  return "partly_approved";
}

/** A part of a withdrawn request reads as withdrawn, whatever its stored status (the part guard froze it). */
export function partViewStatus(requestStatus: "active" | "withdrawn", partStatus: "pending" | "approved" | "declined"): LeavePartViewStatus {
  return requestStatus === "withdrawn" ? "withdrawn" : partStatus;
}

/** The instant the leave starts: the first day at the start time (00:00 when none), in the tenant zone. */
export function leaveStartInstant(r: Pick<LeaveRange, "startsOn" | "startsTime">, timeZone: string): Date {
  return localToUtc(r.startsOn, r.startsTime ?? "00:00", timeZone);
}

/** True once the start instant is reached (the exact instant counts as started). */
export function leaveHasStarted(r: LeaveRange, now: Date, timeZone: string): boolean {
  return leaveStartInstant(r, timeZone).getTime() <= now.getTime();
}

/**
 * The window of the needs-substitute list (#105): `from` defaults to now, `to` to `from` + 28 days;
 * both are ISO instants, the window is not reversed and at most 92 days wide. Null when it is not.
 */
export function coverWindow(raw: { from?: string; to?: string }, now: Date): { from: Date; to: Date } | null {
  const from = raw.from === undefined ? now : new Date(raw.from);
  if (Number.isNaN(from.getTime())) return null;
  const to = raw.to === undefined ? new Date(from.getTime() + DEFAULT_COVER_DAYS * 86_400_000) : new Date(raw.to);
  if (Number.isNaN(to.getTime()) || to <= from) return null;
  if (to.getTime() - from.getTime() > MAX_COVER_DAYS * 86_400_000) return null;
  return { from, to };
}
