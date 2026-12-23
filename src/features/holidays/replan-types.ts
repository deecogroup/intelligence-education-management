// Closure re-plan (issue #102): wire types shared by the service, the Server Actions and the
// dialogs. No server code here, so client components may import them. Contract:
// docs/specs/architecture.md section 4 "Migrated: closure re-plan".
import type { SessionGuest } from "@/features/classes/session-guests-types";
import type { SessionFlagProblem } from "@/lib/audit/actions";

/** Sessions per confirm (the preview lists the same first 200). */
export const MAX_REPLAN_BATCH = 200;

export type SkipReason = "not_affected" | "taught" | "has_attendance" | "cancelled" | "class_closed" | "in_past" | "still_closed" | "already_back";
/**
 * Problems that set the "needs fixing" flag (AC3, defaults row 253): a clash that blocks or needs an
 * override (teacher, room, student, more students than the room holds) or a session written without
 * the class's room or teacher. The warnings (`teacher_unavailable`, `closed_day`) are listed in the
 * preview and next to a flagged session but never flag a session on their own: the teacher's
 * recorded hours are advisory (defaults row 225) and would flag almost every replacement.
 */
export const FLAGGING_PROBLEMS = ["teacher", "room", "student", "capacity", "no_room", "no_teacher"] as const satisfies readonly SessionFlagProblem[];

/** True when one of the problems flags the session (see FLAGGING_PROBLEMS). */
export function needsFlag(problems: readonly string[]): boolean {
  return problems.some((p) => (FLAGGING_PROBLEMS as readonly string[]).includes(p));
}

/** UTC ISO instants; `problems` holds every problem found, warnings too (`needsFlag` tells whether they flag). */
export type ProposedSlot = { startsAt: string; endsAt: string; problems: SessionFlagProblem[] };

export type ClosureReplanPreview = {
  holidayId: string;
  holidayVersion: number;
  scope: "center" | "branch";
  branchId: string | null;
  startDate: string;
  endDate: string;
  timeZone: string;
  /** Affected sessions in all (may exceed the batch). */
  total: number;
  classes: {
    classId: string;
    classCode: string;
    className: string;
    branchId: string;
    plannedEndDate: { from: string | null; to: string | null };
    sessions: {
      id: string;
      sequenceNo: number;
      startsAt: string;
      endsAt: string;
      status: "scheduled" | "moved";
      inPast: boolean;
      /** Null: no slot within the planning horizon. */
      replacement: ProposedSlot | null;
    }[];
    /** On the closed days, untouched. */
    kept: { id: string; startsAt: string; reason: "taught" | "has_attendance" }[];
  }[];
};

export type ClosureReplanResult = {
  cancelled: number;
  replaced: number;
  flagged: number;
  noSlot: number;
  skipped: { id: string; reason: SkipReason }[];
  classes: { classId: string; plannedEndDate: string | null; flaggedSessionIds: string[] }[];
  /** Affected sessions still on the closure after this batch. */
  remaining: number;
  /** #399: one-day guests of the cancelled sessions; staff call the families of the released ones. */
  guests: SessionGuest[];
};

export type ClosureRestorePreview = {
  timeZone: string;
  total: number;
  classes: {
    classId: string;
    classCode: string;
    className: string;
    branchId: string;
    sessions: {
      cancelledId: string;
      sequenceNo: number;
      startsAt: string;
      endsAt: string;
      how: "move_back" | "add";
      replacementId: string | null;
      problems: SessionFlagProblem[];
    }[];
  }[];
};

export type ClosureRestoreResult = {
  movedBack: number;
  added: number;
  flagged: number;
  skipped: { id: string; reason: SkipReason }[];
  classes: { classId: string; plannedEndDate: string | null; flaggedSessionIds: string[] }[];
  /** #399: one-day guests of replacement sessions moved back to another day. */
  guests: SessionGuest[];
};
