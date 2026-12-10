// Rules of moving a student to another class of the same course (issue #144) that need no
// database, shared by the service (./move.ts) and the dialog, so the preview warns with the rule
// the save enforces. Contract: docs/specs/architecture.md section 4 "Migrated: moving a student to
// another class (#144)"; defaults rows 24, 41, 89 and 255-259.
import type { StaffRole } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import { joinedDateBounds, joinedDateProblem, type JoinedDateBounds } from "./roster-rules";

/** Lessons listed in a preview at most (a gap larger than this is still counted in `offset`). */
export const MAX_LESSONS_LISTED = 50;

export const addDay = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export type LessonRef = { sequenceNo: number; title: string };
/** `offset` > 0: lessons skipped; < 0: lessons repeated; 0: continues in step; null: nothing to compare. */
export type LessonGap = { offset: number | null; skipped: LessonRef[]; repeated: LessonRef[] };

/**
 * Lessons skipped or repeated by the move. `lastOld` is the syllabus number of the last session of
 * the old class before the move date (`undefined`: the old class has no such session, so nothing
 * was taught there: 0; `null`: it has one without a lesson link); `firstNew` is the number of the
 * target's first session from the move date (`null`: unlinked; `undefined`: the target has no session).
 * `lessons` are the course's syllabus lessons (any order), used for the titles only.
 */
export function lessonGap(lastOld: number | null | undefined, firstNew: number | null | undefined, lessons: readonly LessonRef[]): LessonGap {
  if (firstNew === undefined || firstNew === null || lastOld === null) return { offset: null, skipped: [], repeated: [] };
  const last = lastOld ?? 0;
  const offset = firstNew - (last + 1);
  const between = (from: number, to: number) =>
    lessons
      .filter((l) => l.sequenceNo >= from && l.sequenceNo <= to)
      .sort((a, b) => a.sequenceNo - b.sequenceNo)
      .slice(0, MAX_LESSONS_LISTED);
  return {
    offset,
    skipped: offset > 0 ? between(last + 1, firstNew - 1) : [],
    repeated: offset < 0 ? between(firstNew, last) : [],
  };
}

export type MoveDateInput = {
  today: string;
  /** The target class. */
  startDate: string;
  plannedEndDate: string | null;
  role: StaffRole;
  /** The old place's joined date: the move is at least a day after it. */
  oldJoinedOn: string;
  /** The last local day with attendance on the old place (kept; the old class's last day is not before it). */
  lastAttendedOn: string | null;
};

/** Earliest and latest move date this role may choose (the target's joined-date bounds, defaults row 89, and the old place's own limits). */
export function moveDateBounds(input: MoveDateInput): JoinedDateBounds {
  const bounds = joinedDateBounds({ today: input.today, startDate: input.startDate, plannedEndDate: input.plannedEndDate, role: input.role });
  const oldMin = [addDay(input.oldJoinedOn, 1), input.lastAttendedOn ? addDay(input.lastAttendedOn, 1) : null].filter((d): d is string => d !== null);
  return { min: [bounds.min, ...oldMin].sort().at(-1)!, max: bounds.max };
}

export type MoveDateProblem = {
  code: Extract<ErrorCode, "classes.move_before_joined" | "classes.left_before_attendance" | "classes.joined_before_start" | "classes.joined_in_past" | "classes.joined_too_late">;
  date: string;
};

/** Why a move date is refused (the old place's limits first, then the target's), with the date the message names; null when allowed. */
export function moveDateProblem(movedOn: string, input: MoveDateInput): MoveDateProblem | null {
  if (movedOn <= input.oldJoinedOn) return { code: "classes.move_before_joined", date: addDay(input.oldJoinedOn, 1) };
  if (input.lastAttendedOn !== null && movedOn <= input.lastAttendedOn) return { code: "classes.left_before_attendance", date: input.lastAttendedOn };
  const bounds = joinedDateBounds({ today: input.today, startDate: input.startDate, plannedEndDate: input.plannedEndDate, role: input.role });
  return joinedDateProblem(movedOn, bounds, input.startDate);
}

/** The move date offered first: today or the target's start date, whichever is later, but inside the allowed range. */
export function defaultMovedOn(input: MoveDateInput): string {
  const first = input.startDate > input.today ? input.startDate : input.today;
  const { min, max } = moveDateBounds(input);
  if (first < min) return min;
  return first > max ? max : first;
}

/** The place's `left_on` after a move on `movedOn`: the day before (`left_on` is never later than it). */
export const lastDayInOld = (movedOn: string): string => addDay(movedOn, -1);
