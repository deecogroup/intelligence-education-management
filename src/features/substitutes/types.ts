// Substitutes (issue #106): wire types shared by the service, the actions and the picker. No server
// code here, so client components may import them. Contract: docs/specs/architecture.md section 4
// "Migrated: substitutes".
import type { Clash } from "@/features/clashes/types";

/** The suggestion list reads at most this many teachers (by name); the rest of a big center is not offered. */
export const MAX_CANDIDATES = 200;
/** The longest name search the picker takes. */
export const PICKER_QUERY_MAX = 100;

export type LevelMatch = "match" | "any_level" | "no_course_level" | "mismatch";
export type CandidateAvailability = "available" | "not_recorded" | "outside_hours" | "day_off";

export type SubstituteCandidate = {
  teacherId: string;
  fullName: string;
  levels: string[];
  levelMatch: LevelMatch;
  availability: CandidateAvailability;
  /** No detail, ever: never the other class, room, booking purpose, times, or that it is leave. */
  clashes: { otherBranch: boolean; travel: boolean }[];
  /** Teaches at the session's branch (teacher_branch). */
  atBranch: boolean;
  /** The home branch is not the session's branch (the AC1 label). */
  otherBranch: boolean;
  /** Only when the caller holds that branch (the owner: all). */
  homeBranchName: string | null;
  /** Assigning adds the session's branch to the teacher. */
  needsBranch: boolean;
  /** Teaches at the branch, or the caller may add the branch. */
  canAssign: boolean;
  /** The session's substitute now. */
  current: boolean;
  /**
   * #364 item 5: no pay rate at the session's branch for this course and day, so the lesson would be unpriced on the
   * pay statement (the screen asks HR to set one). null when the caller does not read teacher pay at that branch.
   * Never an amount.
   */
  noPayRate: boolean | null;
  /** No clash, available (or not recorded), not another level, and assignable. */
  suggested: boolean;
};

export type SubstituteSession = {
  id: string;
  version: number;
  branchId: string;
  branchName: string;
  classId: string;
  classCode: string;
  className: string;
  courseLevel: string | null;
  /** ISO UTC; shown in the tenant zone. */
  startsAt: string;
  endsAt: string;
  status: "scheduled" | "moved";
  teacherId: string;
  teacherName: string;
  substituteTeacherId: string | null;
  substituteName: string | null;
  /** The approved leave part that puts the session on the needs-substitute list, if any. */
  leavePartId: string | null;
  /** The "when" rule holds: the substitute can still be set, changed or removed. */
  editable: boolean;
};

export type SubstitutePicker = {
  session: SubstituteSession;
  /** Ranked. */
  suggested: SubstituteCandidate[];
  /** Ranked, with their reasons. */
  others: SubstituteCandidate[];
  travelBufferMinutes: number;
  /** The caller's role is in `schedule.clash_override_roles`. */
  canOverride: boolean;
  /** The caller may add pay rates at the session's branch (the owner), so the unpriced prompt links to them (#364 item 5). */
  canSetPayRate: boolean;
  timeZone: string;
  /** The name search applied ("" for none). */
  query: string;
  /** More teachers matched than the page holds (MAX_CANDIDATES): search by name to narrow the list. */
  truncated: boolean;
};

export type SubstituteSaved = {
  version: number;
  substituteTeacherId: string | null;
  changeId: string;
  clashWarnings: Clash[];
  branchAdded: boolean;
};

/** A row of app_teacher_timetable, as read by the picker. */
export type TimetableItem = {
  teacherId: string;
  kind: "teacher" | "substitute" | "replaced" | "busy";
  startsAt: Date;
  endsAt: Date;
  branchId: string;
  classSessionId: string | null;
  status: string | null;
};
