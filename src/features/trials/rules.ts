// Trial lesson rules (issue #154) that need no database. Shared by the service, the lead detail
// and the booking dialog, so the screen explains the rule the server enforces.
import type { LeadStage } from "@/db/schema";
import type { AttendanceStatus } from "@/features/attendance/sheet";
import type { ClassSessionStatus } from "@/db/schema";
import type { TrialState } from "./types";

/** A lead in these stages cannot be booked (reopen it first). */
export function leadClosed(stage: LeadStage): boolean {
  return stage === "enrolled" || stage === "lost";
}

/**
 * Whether booking moves the lead to `trial` (defaults rows 6, 229): the center uses the trial
 * stages and the lead is still before the trial. A lead already in `trial` stays.
 */
export function bookingMovesStage(stage: LeadStage, trialStagesOn: boolean): boolean {
  return trialStagesOn && (stage === "enquiry" || stage === "placement_test" || stage === "trial_done");
}

/** Whether an attendance mark counts as the lead having tried the class (defaults row 230). */
export function markCountsAsDone(mark: AttendanceStatus | null): boolean {
  return mark === "present" || mark === "late";
}

/** The derived state of a trial place from its attendance mark and its session's status. */
export function trialState(mark: AttendanceStatus | null, sessionStatus: ClassSessionStatus | null): TrialState {
  if (mark === "present" || mark === "late") return "done";
  if (mark === "absent" || mark === "excused") return "missed";
  if (sessionStatus === "cancelled") return "session_cancelled";
  return "booked";
}
