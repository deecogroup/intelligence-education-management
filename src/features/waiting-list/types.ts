// Waiting list of a planned class and the class opening (issue #145, defaults rows 24, 41, 213 and
// 275-280). Contract: docs/specs/architecture.md section 4 "Migrated: waiting list and class opening".
import type { ClassStatus, StudentStatus, WaitingListStatus } from "@/db";

/** Entries added to a list in one call, and entries offered in one call (the dialogs' limits). */
export const MAX_ADD_PER_CALL = 20;
export const MAX_OFFER_PER_CALL = 50;
export const MAX_OPENING_OFFERS = 100;
export const MAX_PAST_ENTRIES = 50;
export const MAX_WAITING_CANDIDATES = 50;
export const MAX_NOTE_LENGTH = 500;

export type WaitingEntry = {
  id: string;
  version: number;
  studentId: string;
  studentCode: string;
  fullName: string;
  /** At read time (`left`: the student left after being added). */
  studentStatus: StudentStatus;
  note: string | null;
  /** ISO UTC. */
  addedAt: string;
  offeredAt: string | null;
  /** Who marked the offer (staff name), when the login is readable. */
  offeredByName: string | null;
  status: WaitingListStatus;
  /** An active enrolment of this student in the class's course and branch (for "Xếp lớp" via #39). */
  enrolmentId: string | null;
  /** 1-based among waiting entries, by added_at, id; null for placed and withdrawn. */
  position: number | null;
};

export type WaitingList = {
  class: {
    id: string;
    status: ClassStatus;
    courseId: string;
    startDate: string;
    minStudents: number | null;
    maxStudents: number;
    unscheduled: boolean;
  };
  /** By added_at, id. */
  waiting: WaitingEntry[];
  /** Placed and withdrawn, newest status change first, at most 50. */
  past: WaitingEntry[];
  waitingCount: number;
  minimumReached: boolean;
  /** Students on the roster today or later (the opening dialog preselects `maxStudents - rosterCount`). */
  rosterCount: number;
  /** can(write, waiting_lists, branch) and the class is planned. */
  canEdit: boolean;
  /** can(write, waiting_lists, branch), whatever the class status: a waiting entry can always be withdrawn (#395). */
  canWithdraw: boolean;
  /** can(write, class_opening, branch) and the class is unscheduled. */
  canConfirm: boolean;
};

export type WaitingCandidate = { studentId: string; studentCode: string; fullName: string; status: "lead" | "enrolled" };

export type WaitingAdded = { added: number; waitingCount: number; minimumReached: boolean };
