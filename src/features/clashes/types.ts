// Clash checks (issue #100): wire types shared by the service, the class service and the clash
// panel. No server code here, so client components may import them. Contract:
// docs/specs/architecture.md section 4 "Migrated: clash checks".
import type { ClassNoticePreview, SessionGuest } from "@/features/classes/session-guests-types";
import type { RoomBookingPurpose, RoomClashItem } from "@/features/room-bookings/types";

/** A class plan has at most this many sessions to check; more is `validation.invalid`. */
export const MAX_PROPOSED_SESSIONS = 400;
/** Students a roster add may pass to the check at once. */
export const MAX_CLASH_STUDENTS = 50;

export const CLASH_KINDS = ["teacher", "teacher_unavailable", "room", "student", "closed_day", "capacity"] as const;
export type ClashKind = (typeof CLASH_KINDS)[number];
export type ClashSeverity = "block" | "override" | "warning";

export type ProposedSession = {
  /** The caller's handle, echoed in each clash (e.g. the sequence number or a session id). */
  key: string;
  /** UTC instants, end after start, at most 24 hours. */
  startsAt: Date;
  endsAt: Date;
  /** The effective teacher (the substitute when there is one). */
  teacherId: string | null;
  roomId: string | null;
};

export type ClashDraft = {
  /** Every proposed session is at this branch (the class's). */
  branchId: string;
  sessions: ProposedSession[];
  /** An existing class: its own sessions are never clashes; its roster is read. */
  classId?: string | null;
  /** Sessions being replaced or moved (one-off moves; not used by #100). */
  excludeSessionIds?: string[];
  /** The class maximum for the capacity check (null: none). */
  maxStudents?: number | null;
  /**
   * The save keeps the class's room and adds no students (a class edit, #311 item 6): a roster already over
   * the room is then a warning, not a block. Ignored when `studentIds` is set.
   */
  roomUnchanged?: boolean;
  /** Students the save adds (roster add), at most 50. */
  studentIds?: string[];
  /** Limit the check (default: every kind). */
  kinds?: ClashKind[];
};

type ClashBase = {
  key: string;
  /** Local date (tenant zone) of the proposed session, `YYYY-MM-DD`. */
  date: string;
  /** The proposed session, ISO UTC. */
  startsAt: string;
  endsAt: string;
};

export type TeacherClashWith =
  | { kind: "session"; classSessionId: string; classId: string; className: string; classCode: string; startsAt: string; endsAt: string; role: "teacher" | "substitute" }
  | { kind: "booking"; roomBookingId: string; purpose: RoomBookingPurpose; startsAt: string; endsAt: string }
  /** Anything else (another branch above all): no detail at all. */
  | { kind: "busy" };

export type StudentClashWith = {
  classSessionId: string;
  classId: string;
  className: string;
  classCode: string;
  startsAt: string;
  endsAt: string;
  /** #126: the other lesson is a separate make-up lesson (a room booking; `classSessionId` and `classId` are its id, the names are empty). */
  separateMakeup?: boolean;
};

export type Clash = ClashBase &
  (
    | {
        kind: "teacher";
        severity: "override";
        teacherId: string;
        otherBranch: boolean;
        /** No overlap, but less than the travel buffer apart at another branch. */
        travel: boolean;
        with: TeacherClashWith;
      }
    | { kind: "teacher_unavailable"; severity: "warning"; teacherId: string; reason: "day_off" | "outside_hours" }
    | { kind: "room"; severity: "block"; roomId: string; with: RoomClashItem }
    | { kind: "student"; severity: "override"; studentId: string; studentCode: string; fullName: string; with: StudentClashWith }
    | { kind: "closed_day"; severity: "warning"; holidayName: string; scope: "center" | "branch" }
    | { kind: "capacity"; severity: "block" | "warning"; count: number; maxStudents: number | null; roomCapacity: number | null }
  );

export type ClashReport = {
  /** By start, then severity (block, override, warning), then key. */
  clashes: Clash[];
  /** Some clash is `block`. */
  blocked: boolean;
  /** Some clash is `override`. */
  needsOverride: boolean;
  /** The caller's role is in `schedule.clash_override_roles`. */
  canOverride: boolean;
  travelBufferMinutes: number;
};

/** What the create-class form shows while the user edits (issue #100 AC2). */
export type ClassClashPreview = ClashReport & {
  sessionCount: number;
  plannedEndDate: string | null;
  /** The tenant's zone, for the local times of the panel. */
  timeZone: string;
  /** Edit of the timetable or start date (#399): the one-day guests whose bookings the save undoes; else empty. */
  guests: SessionGuest[];
  /** Edit (#399): the "tell the families" box; null for a new class. */
  notice: ClassNoticePreview | null;
};

/** Details of a `classes.clashes` refusal. */
export type ClassClashesDetails = { clashes: Clash[]; canOverride: boolean; timeZone?: string };

/** Why a save goes ahead despite teacher or student clashes (codes only; labels: glossary). */
export { CLASH_OVERRIDE_REASON_CODES, type ClashOverrideReasonCode } from "@/lib/audit/actions";
