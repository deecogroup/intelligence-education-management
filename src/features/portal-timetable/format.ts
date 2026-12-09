// Display values for the portal timetable (issue #44 AC2). Pure. Times are UTC instants in the
// database and shown as the center's local date (`dd/MM/yyyy`), ISO weekday (1 = Monday, for
// the glossary weekday names) and 24-hour `HH:mm` times.
import { toLocal } from "@/features/classes/plan";
import { formatDate } from "@/lib/format/date";

export type PortalSessionRow = {
  classSessionId: string;
  className: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  branchName: string;
  roomName: string | null;
  teacherDisplayName: string | null;
  /** A make-up session booked with a make-up credit (migration 0085). */
  isMakeup?: boolean;
};

export type PortalSessionView = {
  id: string;
  className: string;
  /** `dd/MM/yyyy` in the center's time zone. */
  date: string;
  /** ISO weekday of `date`: 1 = Thứ Hai … 7 = Chủ nhật. */
  weekday: number;
  /** `HH:mm`, 24-hour, in the center's time zone. */
  startTime: string;
  endTime: string;
  cancelled: boolean;
  /** The center changed the time (the previous time is not stored). */
  moved: boolean;
  makeup: boolean;
  branchName: string;
  roomName: string | null;
  teacherName: string | null;
};

export function toSessionView(row: PortalSessionRow, timeZone: string): PortalSessionView {
  const start = toLocal(row.startsAt, timeZone);
  const end = toLocal(row.endsAt, timeZone);
  return {
    id: row.classSessionId,
    className: row.className,
    date: formatDate(start.date),
    weekday: start.weekday,
    startTime: start.time,
    endTime: end.time,
    cancelled: row.status === "cancelled",
    moved: row.status === "moved",
    makeup: row.isMakeup === true,
    branchName: row.branchName,
    roomName: row.roomName,
    teacherName: row.teacherDisplayName,
  };
}
