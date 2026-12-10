// Closure re-plan (issue #102): wire types shared by the service, the Server Actions and the
// dialogs. No server code here, so client components may import them. Contract:
// docs/specs/architecture.md section 4 "Migrated: closure re-plan".
import type { SessionFlagProblem } from "@/lib/audit/actions";

/** Sessions per confirm (the preview lists the same first 200). */
export const MAX_REPLAN_BATCH = 200;

export type SkipReason = "not_affected" | "taught" | "has_attendance" | "cancelled" | "class_closed" | "in_past" | "still_closed" | "already_back";
/** UTC ISO instants. */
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
};
