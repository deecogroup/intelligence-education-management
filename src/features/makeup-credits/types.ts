// Make-up credits on the student profile (issue #125, slice B). Contract: architecture.md §4
// "Migrated: make-up credits from attendance". Plain data only; no names of people but the
// manager who granted an exception, no tuition.
import type { MakeupCreditKind, MakeupCreditStatus, MakeupWithheldReason } from "@/db/schema";

export const EXCEPTION_REASON_MAX = 500;
/** An absent mark counts as grantable for this many days after its session (a manager's window). */
export const GRANTABLE_DAYS = 120;
export const GRANTABLE_LIMIT = 50;

export type MakeupCreditRow = {
  id: string;
  version: number;
  enrolmentId: string;
  courseName: string;
  kind: MakeupCreditKind;
  status: MakeupCreditStatus;
  /** Local date of the missed session (`YYYY-MM-DD`). */
  missedOn: string;
  className: string;
  classCode: string;
  /** Last local day it can be used; null = never expires. */
  validUntil: string | null;
  expired: boolean;
  /** Local date of the make-up session while scheduled or used. */
  scheduledOn: string | null;
  usedAt: string | null;
  expiredAt: string | null;
  cancelledAt: string | null;
  /** Local date it was cancelled (`YYYY-MM-DD`). */
  cancelledOn: string | null;
  /** Owner and branch managers only; null for accountant and sales. */
  exceptionReason: string | null;
  grantedByName: string | null;
};

export type WithheldRow = {
  enrolmentId: string;
  courseName: string;
  missedOn: string;
  className: string;
  reason: MakeupWithheldReason;
  heldCount: number | null;
  maxHeld: number | null;
  decidedAt: string;
};

export type HeldCount = { enrolmentId: string; courseName: string; unused: number; maxHeld: number | null };

export type SessionsLeft = { enrolmentId: string; sessionsPurchased: number | null; sessionsLeft: number | null };

export type GrantableMark = {
  attendanceId: string;
  enrolmentId: string;
  courseName: string;
  missedOn: string;
  className: string;
};

export type MakeupCreditsView = {
  studentId: string;
  branchId: string;
  credits: MakeupCreditRow[];
  withheld: WithheldRow[];
  held: HeldCount[];
  sessionsLeft: SessionsLeft[];
  canGrant: boolean;
  /** Only when `canGrant`. */
  grantable: GrantableMark[];
};
