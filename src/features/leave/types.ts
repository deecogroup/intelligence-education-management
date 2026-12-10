// Teacher leave requests (issue #104, slice C; architecture.md "Migrated: teacher leave requests").
export type LocalTime = string; // "HH:MM", minutes only (same as availability)

export type LeaveRange = {
  /** YYYY-MM-DD, local (tenant zone); endsOn >= startsOn and < startsOn + 366. */
  startsOn: string;
  endsOn: string;
  /** null = from the start of the first day. */
  startsTime: LocalTime | null;
  /** null = to the end of the last day; never "00:00". One day with both times: endsTime > startsTime. */
  endsTime: LocalTime | null;
};

export const MAX_PREVIEW_SESSIONS = 200;
/** A request may start at most this many days in the past (a late sick note). */
export const MAX_DAYS_BACK = 30;
/** A request covers at most this many days after its first day. */
export const MAX_DAYS_AHEAD = 365;
export const LEAVE_REASON_MAX_LENGTH = 1000;

export const LEAVE_PART_VIEW_STATUSES = ["pending", "approved", "declined", "withdrawn"] as const;
export const LEAVE_OVERALL_STATUSES = ["pending", "approved", "partly_approved", "declined", "withdrawn"] as const;
export type LeavePartViewStatus = (typeof LEAVE_PART_VIEW_STATUSES)[number];
export type LeaveOverallStatus = (typeof LEAVE_OVERALL_STATUSES)[number];

export type LeavePreview = {
  branches: {
    branchId: string;
    branchName: string;
    sessions: {
      classSessionId: string;
      startsAt: string; // ISO UTC
      endsAt: string;
      /** null: the class is not readable by the caller */
      classCode: string | null;
      className: string | null;
    }[];
  }[];
  /** All sessions in the range; at most MAX_PREVIEW_SESSIONS are listed. */
  sessionTotal: number;
  /** No session: the request goes to the home branch for the record (AC3). */
  homeBranchOnly: boolean;
  /** The teacher's home branch (where the request goes when no session is affected). */
  homeBranch: { branchId: string; branchName: string };
  /** The teacher's other active requests that overlap the range (a warning). */
  overlapping: { leaveRequestId: string; startsOn: string; endsOn: string }[];
};

export type LeavePartView = {
  id: string;
  branchId: string;
  branchName: string;
  /** "withdrawn" when the request is withdrawn. */
  status: LeavePartViewStatus;
  decidedAt: string | null;
  /** The manager's note (#105), shown to the teacher. */
  note: string | null;
};

export type LeaveRequestView = LeaveRange & {
  id: string;
  teacherId: string;
  teacherName: string | null;
  reason: string | null;
  overall: LeaveOverallStatus;
  /**
   * Whether the caller reads every part, so `overall` is the request's real status (#105 AC5, defaults
   * row 35): the teacher, the owner and HR of the home branch. Others (a branch manager, HR of an affected
   * branch) see only their branches' parts, and `overall` then reflects those parts only.
   */
  overallVisible: boolean;
  createdAt: string;
  withdrawnAt: string | null;
  version: number;
  /** Every part for the teacher, the owner and the home HR; the caller's own branches for others. */
  parts: LeavePartView[];
  /** withdrawLeaveRequest's rule for this caller, now. */
  canWithdraw: boolean;
};

// Leave decisions (issue #105, slice C; architecture.md "Migrated: leave decisions").
export const LEAVE_DECISIONS = ["approved", "declined"] as const;
export type LeaveDecision = (typeof LEAVE_DECISIONS)[number];
export const LEAVE_NOTE_MAX = 500; // leave_request_part_note_check
export const LEAVE_INBOX_FILTERS = ["pending", "decided"] as const;
export type LeaveInboxFilter = (typeof LEAVE_INBOX_FILTERS)[number];
export const MAX_COVER_DAYS = 92; // widest needs-substitute window
export const DEFAULT_COVER_DAYS = 28;
export const MAX_INBOX_PAGE = 50;

export type LeavePartSession = {
  classSessionId: string;
  startsAt: string; // ISO UTC
  endsAt: string;
  classId: string;
  classCode: string;
  className: string;
  status: "scheduled" | "moved" | "taught";
  substituteTeacherId: string | null;
  substituteName: string | null; // set = covered
  needsSubstitute: boolean;
};

export type LeaveInboxItem = LeaveRange & {
  partId: string;
  leaveRequestId: string;
  branchId: string;
  branchName: string;
  teacherId: string;
  teacherName: string;
  status: LeavePartViewStatus; // partViewStatus(request, part)
  lessonCount: number; // rows of app_leave_part_sessions
  needsSubstituteCount: number; // of those, needs_substitute
  requestedAt: string;
  decidedAt: string | null;
  version: number;
  /** Pending, request active, and the caller may decide this branch. */
  canDecide: boolean;
};

export type LeavePartDetail = LeaveInboxItem & {
  reason: string | null;
  note: string | null;
  decidedByName: string | null;
  sessions: LeavePartSession[];
  /** Only for callers who read every part of the request (the owner and the home branch's HR). */
  overall: LeaveOverallStatus | null;
};

export type NeedsSubstituteItem = {
  classSessionId: string;
  startsAt: string;
  endsAt: string;
  branchId: string;
  branchName: string;
  classId: string;
  classCode: string;
  className: string;
  teacherId: string;
  teacherName: string; // the teacher on leave
  leaveRequestPartId: string;
  leaveRequestId: string;
};
