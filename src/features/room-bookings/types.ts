// Room bookings (issue #107): wire types shared by the service and the screen. No server code
// here, so client components may import them.
import type { ROOM_BOOKING_PURPOSES } from "@/db/schema";

export type RoomBookingPurpose = (typeof ROOM_BOOKING_PURPOSES)[number];

export type RoomBookingView = {
  id: string;
  branchId: string;
  roomId: string;
  /** UTC instants as ISO strings. */
  startsAt: string;
  endsAt: string;
  purpose: RoomBookingPurpose;
  peopleCount: number;
  teacherId: string | null;
  teacherName: string | null;
  note: string | null;
  status: "booked" | "cancelled";
  version: number;
  /** Planner at the branch, booking booked and not ended (defaults rows 218, 220). */
  canEdit: boolean;
};

export type RoomCalendarItem =
  | {
      kind: "session";
      id: string;
      classId: string;
      className: string;
      classCode: string;
      startsAt: string;
      endsAt: string;
      status: "scheduled" | "moved" | "taught";
      teacherId: string | null;
    }
  | ({ kind: "booking" } & RoomBookingView);

export type RoomClashItem =
  | { kind: "session"; id: string; classId: string; className: string; classCode: string; startsAt: string; endsAt: string }
  | { kind: "booking"; id: string; purpose: RoomBookingPurpose; startsAt: string; endsAt: string };

export type RoomCalendarRoom = { id: string; name: string; capacity: number; isActive: boolean; items: RoomCalendarItem[] };

export type RoomCalendar = {
  branchId: string;
  /** Local Monday, `YYYY-MM-DD`. */
  weekStart: string;
  /** Local dates of the week that are closed (holidays, closures): shown, not blocking (row 221). */
  closedDays: string[];
  rooms: RoomCalendarRoom[];
};

/** Warning codes a successful save may carry. */
export const TEACHER_BUSY_WARNING = "room_bookings.teacher_busy" as const;
