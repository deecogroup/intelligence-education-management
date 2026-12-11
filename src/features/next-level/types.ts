// Wire types of the next-level proposal (issue #146). No server code, so client components may import
// them. Contract: docs/specs/architecture.md section 4 "Migrated: next-level proposal".
import type { ClassStatus, RenewalDueReason, RenewalStatus, WaitingListStatus } from "@/db/schema";
import type { Slot } from "@/features/classes/pattern";
import type { Clash, ClassClashPreview } from "@/features/clashes/types";
import type { NextLevelState } from "./rules";

export type { NextLevelState };

export type NextLevelStudent = {
  studentId: string;
  studentCode: string;
  fullName: string;
  /** The place's enrolment (class_enrolment.enrolment_id). */
  enrolmentId: string;
  renewal: { id: string; status: RenewalStatus; dueReason: RenewalDueReason } | null;
  /** An active enrolment in the next course at the branch. */
  nextEnrolmentId: string | null;
  /** The student's entry on the successor's waiting list (the latest one), when there is one. */
  waiting: { entryId: string; status: WaitingListStatus; offeredAt: string | null } | null;
  /** An open place in the successor. */
  placed: boolean;
  /** Ticked first: the renewal is not lost and the student is not already waiting or placed. */
  defaultTicked: boolean;
};

export type NextLevelProposal = {
  courseId: string;
  startDate: string;
  slots: Slot[];
  /** The class's teacher and room when they are free for the proposed sessions; null otherwise. */
  teacherId: string | null;
  roomId: string | null;
  teacherBusy: boolean;
  roomBusy: boolean;
  maxStudents: number;
  minStudents: number | null;
  code: string;
  name: string;
  /** The clash report (#100) for the proposal and the default-ticked students; null when no session would be planned. */
  preview: ClassClashPreview | null;
};

export type NextLevelView = {
  class: { id: string; code: string; name: string; branchId: string; courseId: string; courseName: string; status: ClassStatus; lastSessionDate: string | null };
  state: NextLevelState;
  leadDays: number | null;
  /** Local date: `lastSessionDate - leadDays`. */
  availableFrom: string | null;
  nextCourse: { id: string; name: string } | null;
  /** State `due` only. */
  proposal: NextLevelProposal | null;
  successor: { id: string; code: string; name: string; status: ClassStatus; startDate: string; unscheduled: boolean; waitingCount: number } | null;
  /** By full name, student code. */
  students: NextLevelStudent[];
  /** The caller may confirm (write on the class's branch) and the state is `due` or `confirmed`. */
  canConfirm: boolean;
  /** The tenant's time zone, for the clash panel. */
  timeZone: string;
  today: string;
};

export type NextLevelDueItem = { classId: string; code: string; name: string; branchId: string; lastSessionDate: string; nextCourseName: string };

export type NextLevelConfirmed = {
  classId: string;
  scheduled: boolean;
  sessions: number;
  plannedEndDate: string | null;
  confirmed: number;
  renewalsOpened: number;
  tasksCreated: number;
  clashWarnings: Clash[];
  overRoomCapacity: boolean;
};

export type NextLevelMoreConfirmed = { confirmed: number; renewalsOpened: number; tasksCreated: number };
