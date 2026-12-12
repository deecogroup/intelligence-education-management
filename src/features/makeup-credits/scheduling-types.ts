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
