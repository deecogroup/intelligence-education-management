// Renewal list and renewal rules (issue #127, slice B). Plain types and constants, no I/O: shared by
// the service, the screens and the tests. Contract: architecture.md §4 "Migrated: renewal list and
// renewal rules".
import type { RenewalDueReason, RenewalLostReason, RenewalStatus } from "@/db/schema";

/** Renewals per page of the list (keyset on `(due_on, id)`). */
export const RENEWAL_LIST_PAGE_SIZE = 50;
/** Longest contact or leaving note (the `renewal` table's checks). */
export const RENEWAL_NOTE_MAX = 1000;
/** A contact may be dated up to this long ahead (the guard allows 5 minutes of clock drift). */
export const RENEWAL_CONTACT_AHEAD_MS = 5 * 60 * 1000;

/** `open` = due + reminded (the default); `all` = no status filter. */
export const RENEWAL_STATUS_FILTERS = ["open", "due", "reminded", "renewed", "lost", "closed", "all"] as const;
export type RenewalStatusFilter = (typeof RENEWAL_STATUS_FILTERS)[number];

export type RenewalTask = {
  id: string;
  version: number;
  status: "open" | "done" | "closed";
  dueOn: string;
  assignedUserId: string | null;
  assignedName: string | null;
  outcome: string | null;
};

/** An enrolment staff may link by hand to a renewal (a later, not cancelled, non-transfer one). */
export type RenewalLinkOption = { enrolmentId: string; courseName: string; startOn: string };

export type RenewalRow = {
  id: string;
  version: number;
  branchId: string;
  enrolmentId: string;
  studentId: string;
  studentCode: string | null;
  studentName: string | null;
  courseId: string;
  courseName: string;
  billingUnit: "sessions" | "months";
  /** The enrolment's end date (its own, else start + the course's months - 1 day); null for session courses without one. */
  endOn: string | null;
  /** Sessions left (courses sold by sessions), else null. */
  sessionsLeft: number | null;
  sessionsPurchased: number | null;
  dueOn: string;
  dueReason: RenewalDueReason;
  status: RenewalStatus;
  remindersSent: number;
  nextCourseId: string | null;
  nextCourseName: string | null;
  salespersonUserId: string | null;
  salespersonName: string | null;
  /** The credited salesperson can no longer hold the renewal (left, disabled or moved away). */
  salespersonInactive: boolean;
  /** ISO, UTC. */
  lastContactAt: string | null;
  lastContactByName: string | null;
  lastContactNote: string | null;
  lostReason: RenewalLostReason | null;
  lostNote: string | null;
  renewedEnrolmentId: string | null;
  /** Newest renewal task the caller may see (sales see only tasks assigned to them). */
  task: RenewalTask | null;
  /** False when the caller cannot see tasks that exist (sales see their own only). */
  taskVisible: boolean;
  /** For an open renewal: later enrolments of the student that staff may link by hand. */
  linkOptions: RenewalLinkOption[];
};

export type RenewalList = { items: RenewalRow[]; nextCursor: string | null };

export type RenewalSalesperson = { branchId: string; userId: string; name: string };

/** What the daily job and a manager's "sync now" changed. */
export type RenewalSyncChange = "created" | "renewed" | "reopened" | "closed" | "task";
export type SyncedRenewal = {
  renewalId: string;
  taskId: string | null;
  enrolmentId: string;
  branchId: string;
  change: RenewalSyncChange;
};
export type RenewalSyncCounts = { created: number; renewed: number; reopened: number; closed: number; tasks: number };

export type RenewalRuleRow = {
  id: string;
  version: number;
  daysBeforeEnd: number | null;
  sessionsLeftThreshold: number | null;
  nextCourseId: string | null;
};
export type RenewalRuleBranch = {
  branchId: string;
  branchName: string;
  rule: RenewalRuleRow | null;
  canEdit: boolean;
  /** Courses offered at the branch (active), the choices for the next course. */
  nextCourseOptions: { id: string; name: string }[];
};
export type RenewalRulesView = {
  courseId: string;
  courseName: string;
  billingUnit: "sessions" | "months";
  branches: RenewalRuleBranch[];
};
