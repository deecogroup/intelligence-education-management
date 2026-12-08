// Class roster rules (issue #39) that need no database: the default joined date and its bounds
// (defaults row 89), the capacity decision (defaults row 24) and the left-date check. Shared by
// the server (./roster.ts) and the roster tab, so the dialog warns with the rule the server enforces.
import type { StaffRole } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";

/** Most students placed in one go (one dialog submit). */
export const MAX_STUDENTS_PER_ADD = 50;

/** AC2: today (tenant time zone) or the class start date, whichever is later. */
export function defaultJoinDate(today: string, classStartDate: string): string {
  return classStartDate > today ? classStartDate : today;
}

/** How far ahead a joined date may be when the class has no planned end date (defaults row 89). */
export const MAX_JOIN_AHEAD_DAYS = 365;

/** Defaults row 89: owners and branch managers may back-date a joined date down to the class start. */
export function canBackDateJoin(role: StaffRole): boolean {
  return role === "owner" || role === "branch_manager";
}

const addDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export type JoinedDateBounds = {
  /** Earliest joined date: the class start (owner, branch manager), or also not before today (sales). */
  min: string;
  /** Latest joined date: the class's planned end date, else MAX_JOIN_AHEAD_DAYS after today or the class start. */
  max: string;
};

/** Defaults row 89: the joined dates this role may choose for a class. */
export function joinedDateBounds(input: { today: string; startDate: string; plannedEndDate: string | null; role: StaffRole }): JoinedDateBounds {
  const firstDay = defaultJoinDate(input.today, input.startDate);
  const min = canBackDateJoin(input.role) ? input.startDate : firstDay;
  const max = input.plannedEndDate ?? addDays(firstDay, MAX_JOIN_AHEAD_DAYS);
  return { min, max };
}

/** Why a joined date is refused, with the date the message names; null when it is allowed. */
export function joinedDateProblem(
  joinedOn: string,
  bounds: JoinedDateBounds,
  startDate: string,
): { code: Extract<ErrorCode, "classes.joined_before_start" | "classes.joined_in_past" | "classes.joined_too_late">; date: string } | null {
  if (joinedOn < startDate) return { code: "classes.joined_before_start", date: startDate };
  if (joinedOn < bounds.min) return { code: "classes.joined_in_past", date: bounds.min };
  if (joinedOn > bounds.max) return { code: "classes.joined_too_late", date: bounds.max };
  return null;
}

/** Defaults row 24: owners and branch managers may go past the class maximum, with a reason. */
export function canOverrideMaximum(role: StaffRole): boolean {
  return role === "owner" || role === "branch_manager";
}

/** The effective limit: the smaller of the class maximum and the room capacity (no room: the maximum). */
export function rosterLimit(maxStudents: number, roomCapacity: number | null): number {
  return roomCapacity === null ? maxStudents : Math.min(maxStudents, roomCapacity);
}

export type CapacityInput = {
  /** Students on the roster on or after the new joined date. */
  current: number;
  /** Students being added now. */
  adding: number;
  maxStudents: number;
  roomCapacity: number | null;
  role: StaffRole;
  /** Whether the caller gave an override reason. */
  hasReason: boolean;
};

export type CapacityDecision =
  | { ok: true; overMaximum: boolean }
  | { ok: false; code: Extract<ErrorCode, "classes.room_full" | "classes.class_full" | "classes.override_reason_required"> };

/**
 * AC3 (defaults row 24): nobody goes past the room capacity; past the class maximum only an
 * owner or branch manager, and only with a reason; sales never.
 */
export function capacityDecision(input: CapacityInput): CapacityDecision {
  const after = input.current + input.adding;
  if (input.roomCapacity !== null && after > input.roomCapacity) return { ok: false, code: "classes.room_full" };
  if (after <= input.maxStudents) return { ok: true, overMaximum: false };
  if (!canOverrideMaximum(input.role)) return { ok: false, code: "classes.class_full" };
  if (!input.hasReason) return { ok: false, code: "classes.override_reason_required" };
  return { ok: true, overMaximum: true };
}

/**
 * AC4: the left date is the last day on the roster. It may not be before the joined date, nor
 * before the last session the student already has attendance for (that attendance is kept and
 * stays on the student's roster days), nor later than a left date already set.
 */
export function leftDateProblem(
  leftOn: string,
  joinedOn: string,
  lastAttendedOn: string | null,
  currentLeftOn: string | null = null,
): Extract<ErrorCode, "classes.left_before_joined" | "classes.left_before_attendance" | "classes.left_after_current"> | null {
  // A left date already set may only move earlier: a later one would put the student back on
  // sessions without the capacity check of an add.
  if (currentLeftOn !== null && leftOn > currentLeftOn) return "classes.left_after_current";
  if (leftOn < joinedOn) return "classes.left_before_joined";
  if (lastAttendedOn !== null && leftOn < lastAttendedOn) return "classes.left_before_attendance";
  return null;
}
