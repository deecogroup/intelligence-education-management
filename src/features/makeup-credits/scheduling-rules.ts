// Pure rules of make-up scheduling (issue #126). Client-safe.
import { SEPARATE_MAX_MINUTES, SEPARATE_MIN_MINUTES } from "./scheduling-types";

/**
 * #422 item 2: the toast after booking into another class's lesson. A queued confirmation with no
 * queued reminder (the lesson is too soon) must not promise the reminder.
 */
export function makeupDoneKey(d: { confirmation: "queued" | "no_consent" | "not_sent"; reminderQueued: boolean }): string {
  return d.confirmation === "queued" && !d.reminderQueued ? "done.queuedNoReminder" : `done.${d.confirmation}`;
}

const addDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** AC1: from today for `days` local days (today included): `makeup.search_days`. */
export function searchWindow(today: string, days: number): { from: string; to: string } {
  return { from: today, to: addDays(today, Math.max(1, days) - 1) };
}

/**
 * AC5 (defaults row 317): the reminder goes `hoursBefore` hours before the lesson; none when the
 * booking is made less than an hour before that moment (it would go out at once, next to the
 * confirmation). Returns the earliest send time or null.
 */
export function reminderSendAt(startsAt: Date, hoursBefore: number, now: Date): Date | null {
  const at = new Date(startsAt.getTime() - hoursBefore * 3_600_000);
  return at.getTime() - now.getTime() > 3_600_000 ? at : null;
}

/** AC3: a separate lesson lasts 15 minutes to 4 hours and ends after it starts. */
export function separateLengthOk(startsAt: Date, endsAt: Date): boolean {
  const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
  return minutes >= SEPARATE_MIN_MINUTES && minutes <= SEPARATE_MAX_MINUTES;
}

/** The end of a separate lesson from its start and length in minutes. */
export function endFromLength(startsAt: Date, minutes: number): Date {
  return new Date(startsAt.getTime() + minutes * 60_000);
}

/** Whether a student clash may be saved: only with an override the caller is allowed to give. */
export function clashDecision(report: { needsOverride: boolean; canOverride: boolean }, hasOverride: boolean): "ok" | "needs_override" | "not_allowed" {
  if (!report.needsOverride) return "ok";
  if (!hasOverride) return "needs_override";
  return report.canOverride ? "ok" : "not_allowed";
}
