// Make-up scheduling wire types (issue #126, slice B). Client-safe: no server code. Contract:
// architecture.md §4 "Migrated: make-up scheduling". Times are UTC ISO strings, days are
// tenant-local `YYYY-MM-DD`.
import type { MakeupSessionOption } from "@/features/classes/makeup-rules";
import type { RoomBookingView } from "@/features/room-bookings/types";

export type MakeupBooked =
  | {
      kind: "session";
      classSessionId: string;
      classId: string;
      classCode: string;
      className: string;
      startsAt: string;
      endsAt: string;
      day: string;
      placeId: string;
    }
  | { kind: "separate"; roomBookingId: string; roomName: string; teacherName: string | null; startsAt: string; endsAt: string; day: string };

/** A separate make-up lesson already booked at the student's branch that has a free place (#422 item 4, defaults row 313). */
export type SharedLessonOption = {
  roomBookingId: string;
  roomName: string;
  teacherName: string | null;
  startsAt: string;
  endsAt: string;
  /** Local day `YYYY-MM-DD`. */
  day: string;
  /** Students already booked into it (other credits), and the room's places. */
  taken: number;
  capacity: number;
  /** The course and level of the lesson (that of the student booked first), for the label (#553). */
  courseName: string | null;
  level: string | null;
  /** The course is the credit's own; a lesson of another course can still be joined. */
  sameCourse: boolean;
};

export type MakeupOptions = {
  credit: {
    id: string;
    version: number;
    enrolmentId: string;
    studentId: string;
    branchId: string;
    courseId: string;
    courseName: string;
    missedOn: string;
    validUntil: string | null;
    status: "available" | "scheduled";
    scheduled: MakeupBooked | null;
  };
  /** today .. today + makeup.search_days - 1 (local days). */
  window: { from: string; to: string };
  sessions: MakeupSessionOption[];
  more: boolean;
  /** `course.session_minutes`, the default length of a separate lesson. */
  separate: { sessionMinutes: number };
  /** Separate lessons of the branch in the search window with a free place, soonest first (at most 50). */
  shared: SharedLessonOption[];
};

export type SeparateOptions = {
  rooms: { id: string; name: string; capacity: number }[];
  teachers: { id: string; name: string; teachesLevel: boolean; busy: boolean; unavailable: boolean }[];
};

export type MakeupScheduled = {
  creditId: string;
  version: number;
  booked: MakeupBooked;
  moved: boolean;
  overMaximum: boolean;
  confirmation: "queued" | "no_consent" | "not_sent";
  reminderQueued: boolean;
  warnings: string[];
};

export type MakeupBookingRoster = {
  booking: RoomBookingView;
  students: { creditId: string; studentId: string; name: string; status: "scheduled" | "used"; version: number }[];
  canMark: boolean;
};

/** A separate make-up lesson is 15 minutes to 4 hours long. */
export const SEPARATE_MIN_MINUTES = 15;
export const SEPARATE_MAX_MINUTES = 240;
