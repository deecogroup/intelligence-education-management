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
  /** Schedule change marks (#139); all empty unless the change marks are on and the session differs from the plan. */
  /** `dd/MM/yyyy` of the planned start, only when a move changed the time. */
  originalDate: string | null;
  /** `HH:mm` of the planned start, only when a move changed the time. */
  originalStartTime: string | null;
  /** The session was added to the schedule (`replacement`: it makes up for a cancelled one). */
  added: "added" | "replacement" | null;
  roomChanged: boolean;
  substitute: boolean;
};

/** One row of app_portal_session_changes (#139), instants as the database gives them. */
export type PortalSessionChange = {
  classSessionId: string;
  originalStartsAt: Date | null;
  originalEndsAt: Date | null;
  addedAs: string | null;
  roomChanged: boolean;
  substitute: boolean;
};

/** True when any change mark applies to the view. */
export function hasChangeMark(v: PortalSessionView): boolean {
  return v.originalStartTime !== null || v.added !== null || v.roomChanged || v.substitute;
}

/** The view with the change marks of its session (pure; the change is compared with the plan by the database). */
export function withChange(view: PortalSessionView, change: PortalSessionChange | undefined, timeZone: string): PortalSessionView {
  if (!change) return view;
  const original = change.originalStartsAt ? toLocal(change.originalStartsAt, timeZone) : null;
  return {
    ...view,
    originalDate: original ? formatDate(original.date) : null,
    originalStartTime: original ? original.time : null,
    added: change.addedAs === "added" || change.addedAs === "replacement" ? change.addedAs : null,
    roomChanged: change.roomChanged === true,
    substitute: change.substitute === true,
  };
}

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
    originalDate: null,
    originalStartTime: null,
    added: null,
    roomChanged: false,
    substitute: false,
  };
}
