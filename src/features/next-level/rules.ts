// Pure rules of the next-level proposal (issue #146, defaults rows 290-295): when a class's proposal
// is shown, which day the next class starts, its code and name, and which students are ticked first.
// No I/O; ./service.ts reads and writes. Dates are local dates (`YYYY-MM-DD`, the tenant's zone).
import type { ClassStatus, RenewalStatus } from "@/db/schema";
import { addDays, isoWeekday } from "@/features/classes/plan";
import type { Slot } from "@/features/classes/pattern";

export type NextLevelState = "none" | "not_yet" | "due" | "confirmed";

/** Longest class code (class.code) and class name the proposal may suggest. */
export const MAX_CODE_LENGTH = 30;
export const MAX_NAME_LENGTH = 120;
/** Students one confirmation may carry (the service's and the dialog's limit). */
export const MAX_CONFIRM_STUDENTS = 100;
/** Students the clash preview checks at once (the clash check's limit). */
export const MAX_PREVIEW_STUDENTS = 50;

/** The latest local date among the dates given (sessions that are not cancelled), or null. */
export function lastSessionDate(dates: readonly string[]): string | null {
  let last: string | null = null;
  for (const d of dates) if (last === null || d > last) last = d;
  return last;
}

/** The first day the proposal shows: `lastSessionDate` minus the lead days; null without a date or a setting. */
export function availableFrom(last: string | null, leadDays: number | null): string | null {
  return last !== null && leadDays !== null ? addDays(last, -leadDays) : null;
}

export type StateFacts = {
  classStatus: ClassStatus;
  /** Latest local date of the class's sessions that are not cancelled. */
  lastSessionDate: string | null;
  /** `schedule.next_level_lead_days`; null = no proposals. */
  leadDays: number | null;
  /** A renewal rule of the class's course names a next course offered at its branch. */
  hasNextCourse: boolean;
  /** A next-level class that is not cancelled has this class as its preceding class. */
  hasSuccessor: boolean;
  today: string;
};

/**
 * `none`: the class is finished or cancelled, has no session, the setting is empty or no next course
 * is named; `confirmed`: a live successor exists; `not_yet`: before `availableFrom`; else `due` (also after
 * the last session, while the class is open or planned).
 */
export function nextLevelState(f: StateFacts): NextLevelState {
  if (f.classStatus === "finished" || f.classStatus === "cancelled") return "none";
  if (f.lastSessionDate === null || f.leadDays === null || !f.hasNextCourse) return "none";
  if (f.hasSuccessor) return "confirmed";
  const from = availableFrom(f.lastSessionDate, f.leadDays);
  return from !== null && f.today < from ? "not_yet" : "due";
}

/**
 * The first day after `last` (and not before `notBefore`, normally today) whose ISO weekday is in the
 * pattern. Without a pattern: the day after. Works across a week.
 */
export function proposedStartDate(last: string, slots: readonly Pick<Slot, "weekday">[], notBefore?: string): string {
  const weekdays = new Set(slots.map((s) => s.weekday));
  let day = addDays(last, 1);
  if (notBefore && notBefore > day) day = notBefore;
  if (weekdays.size === 0) return day;
  for (let i = 0; i < 7; i += 1) {
    if (weekdays.has(isoWeekday(day))) return day;
    day = addDays(day, 1);
  }
  return day;
}

/** The class code with `-2` (or `-3`, ...: the first not taken at the branch), at most 30 characters. */
export function suggestCode(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((c) => c.toLowerCase()));
  for (let n = 2; n < 1000; n += 1) {
    const suffix = `-${n}`;
    const code = `${base.slice(0, MAX_CODE_LENGTH - suffix.length)}${suffix}`;
    if (!used.has(code.toLowerCase())) return code;
  }
  return `${base.slice(0, MAX_CODE_LENGTH - 4)}-999`;
}

/** The next course's name + " – " + the class name, cut to 120 characters. */
export function suggestName(nextCourseName: string, className: string): string {
  return `${nextCourseName} – ${className}`.slice(0, MAX_NAME_LENGTH);
}

/** The student is ticked first: the renewal is not lost, and the student is not already waiting or placed in the next class. */
export function defaultTicked(f: { renewalStatus: RenewalStatus | null; waiting: boolean; placed: boolean }): boolean {
  return f.renewalStatus !== "lost" && !f.waiting && !f.placed;
}
