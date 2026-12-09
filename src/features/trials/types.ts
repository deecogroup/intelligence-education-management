// Trial lessons (issue #154): wire types shared by the service, the lead detail and the booking
// dialog. No server code here, so client components may import them.
import type { AttendanceStatus } from "@/features/attendance/sheet";
import type { ClassSessionStatus, LeadStage } from "@/db/schema";
import type { TrialConfirmationOutcome } from "@/lib/audit/actions";

export type { TrialConfirmationOutcome };

export type TrialBooked = {
  placeId: string;
  stage: LeadStage;
  stageMoved: boolean;
  confirmation: TrialConfirmationOutcome;
  overMaximum: boolean;
};

/** Derived, never stored: booked, done (present or late), missed (absent or excused), or the session was cancelled. */
export type TrialState = "booked" | "done" | "missed" | "session_cancelled";

export type LeadTrial = {
  placeId: string;
  classId: string;
  classCode: string;
  className: string;
  classSessionId: string | null;
  /** ISO UTC; null when the class has no session on that day any more. */
  startsAt: string | null;
  /** Local date (tenant zone). */
  day: string;
  sessionStatus: ClassSessionStatus | null;
  mark: AttendanceStatus | null;
  state: TrialState;
  /** The caller may cancel it: a lead writer of the branch and no attendance on it yet. */
  canCancel: boolean;
};
