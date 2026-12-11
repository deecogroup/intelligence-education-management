// Teacher weekly availability (issue #103, slice C; architecture.md "Migrated: teacher weekly
// availability"). Types shared by the rules, the service and the screens; no I/O here.
/** Same as TEACHER_AVAILABILITY_KINDS in the schema (kept here so screens need not import the schema). */
export const AVAILABILITY_KINDS = ["available", "day_off"] as const;
export const MAX_RANGES_PER_DAY = 6;
export const MAX_CONFLICTS_LISTED = 50;
export const MAX_GRID_TEACHERS = 200;
/** How far ahead (days) a week may start. */
export const MAX_START_AHEAD_DAYS = 366;

/** `HH:MM`, 00:00-23:59, minutes only. In a grid cell's `busy` the end may be `24:00` (end of the day). */
export type LocalTime = string;
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type TimeRange = { start: LocalTime; end: LocalTime };

export type AvailabilityDay =
  | { weekday: Weekday; kind: "available"; ranges: TimeRange[] }
  | { weekday: Weekday; kind: "day_off" };

export type AvailabilityWeekInput = {
  teacherId: string;
  branchId: string;
  /** `YYYY-MM-DD`, not before today (tenant zone), at most MAX_START_AHEAD_DAYS ahead. */
  validFrom: string;
  /** A weekday without an entry is "not available". */
  days: AvailabilityDay[];
  /** From getAvailability; null when no row existed. */
  revision: string | null;
};

export type AvailabilityPlan = { validFrom: string; validTo: string | null; days: AvailabilityDay[] };

export type TeacherAvailability = {
  teacherId: string;
  branchId: string;
  /** The plan valid today. */
  current: AvailabilityPlan | null;
  /** Plans starting after today, by date. */
  upcoming: AvailabilityPlan[];
  /** Opaque: row count and the latest change of the teacher-branch rows. "0:" when there are none. */
  revision: string;
  travelBufferMinutes: number;
  today: string;
};

/** AC4: a session at the branch the new week does not cover. A warning, never a change. */
export type AvailabilityConflict = {
  classSessionId: string;
  classId: string;
  classCode: string;
  className: string;
  /** ISO UTC. */
  startsAt: string;
  endsAt: string;
  /** Local date. */
  date: string;
  reason: "day_off" | "outside_hours";
};

export type ConflictList = { conflicts: AvailabilityConflict[]; conflictTotal: number };

export type AvailabilitySaved = { revision: string } & ConflictList;

/** AC2 refusal detail. `other.branchId` is null for a branch the caller does not hold ("another branch"). */
export type OtherBranchClash = {
  weekday: number;
  start: LocalTime;
  end: LocalTime;
  other: { branchId: string | null; start: LocalTime; end: LocalTime; validFrom: string; validTo: string | null };
  /** True when the ranges do not overlap but the gap is shorter than the travel buffer. */
  travel: boolean;
};

export type AvailabilityPreview = { otherBranch: OtherBranchClash[] } & ConflictList;

/** A row of app_teacher_availability_elsewhere(). */
export type ElsewhereRow = {
  branchId: string | null;
  weekday: number;
  startTime: LocalTime;
  endTime: LocalTime;
  validFrom: string;
  validTo: string | null;
};

export type GridCell = {
  date: string;
  off: boolean;
  available: TimeRange[];
  /** Clipped to the day; times only, no class, room, branch or kind. */
  busy: TimeRange[];
};

export type AvailabilityGrid = {
  branchId: string;
  weekStart: string;
  /** Seven local dates, Monday first. */
  days: string[];
  teachers: { teacherId: string; fullName: string; hasAvailability: boolean; cells: GridCell[] }[];
  travelBufferMinutes: number;
  /** True when the branch has more teachers than MAX_GRID_TEACHERS (the rest are not shown). */
  truncated: boolean;
};

/** One branch of the editor screen: the teacher's plans there and whether the caller may change them. */
export type AvailabilityBranchScreen = {
  branchId: string;
  branchName: string;
  writable: boolean;
  availability: TeacherAvailability;
};

export type AvailabilityScreen = {
  teacher: { id: string; fullName: string };
  branches: AvailabilityBranchScreen[];
  today: string;
  /** The center's time zone, to show session times. */
  timeZone: string;
};
