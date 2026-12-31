// Portal attendance and make-up credits (issue #133): pure row-to-view helpers shared by the
// service and unit-tested. Rows come from the definers of migration 0085
// (architecture.md "Migrated: portal attendance and make-up credits"). Unknown enum values from
// the database map to null / the safest value, as portal-lessons does. The attendance mark's own
// note and a credit's exception reason are never in these rows, so they cannot reach a view.
import { toLocal } from "@/features/classes/plan";
import { formatTimeRange } from "@/lib/format/date";

export { cursorParam, parseCursor, type PortalLessonsCursor as PortalAttendanceCursor } from "@/features/portal-lessons/format";

export type AttendanceMark = "present" | "absent" | "late" | "excused";
export type SessionMark = "scheduled" | "moved" | "cancelled" | "taught";
export type CreditStatus = "available" | "scheduled" | "used" | "expired";

const MARKS = new Set<string>(["present", "absent", "late", "excused"]);
const SESSION_MARKS = new Set<string>(["scheduled", "moved", "cancelled", "taught"]);
const CREDIT_STATUSES = new Set<string>(["available", "scheduled", "used", "expired"]);

export const attendanceMark = (v: string | null): AttendanceMark | null => (v && MARKS.has(v) ? (v as AttendanceMark) : null);
// An unknown session status reads as a plain scheduled session (no mark).
export const sessionMark = (v: string | null): SessionMark => (v && SESSION_MARKS.has(v) ? (v as SessionMark) : "scheduled");
// An unknown credit status reads as expired: never promise a make-up the database did not state.
export const creditStatus = (v: string | null): CreditStatus => (v && CREDIT_STATUSES.has(v) ? (v as CreditStatus) : "expired");

/** `yyyy-mm-dd` of a date column the driver returns as a string or a Date. */
export const dayOf = (v: string | Date): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export type AttendanceRow = {
  class_session_id: string;
  class_name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  session_day: string | Date;
  session_status: string;
  attendance_status: string | null;
  is_makeup: boolean;
  has_report: boolean;
  teacher_note: string | null;
  ai_assisted: boolean;
};

export type PortalAttendanceItem = {
  sessionId: string;
  className: string;
  /** `yyyy-mm-dd`, local. */
  date: string;
  /** `HH:mm–HH:mm`, local. */
  time: string;
  sessionStatus: SessionMark;
  attendance: AttendanceMark | null;
  makeup: boolean;
  lessonHref: string | null;
  teacherNote: string | null;
  /** AI helped write the note (#699); only ever true with a note. */
  aiAssisted: boolean;
};

const timeRange = (startsAt: string | Date, endsAt: string | Date, tz: string) =>
  formatTimeRange(toLocal(new Date(startsAt), tz).time, toLocal(new Date(endsAt), tz).time);

export function toAttendanceItem(r: AttendanceRow, studentId: string, timeZone: string): PortalAttendanceItem {
  return {
    sessionId: r.class_session_id,
    className: r.class_name,
    date: dayOf(r.session_day),
    time: timeRange(r.starts_at, r.ends_at, timeZone),
    sessionStatus: sessionMark(r.session_status),
    attendance: attendanceMark(r.attendance_status),
    makeup: r.is_makeup === true,
    lessonHref: r.has_report ? `/portal/learning/${r.class_session_id}?child=${studentId}` : null,
    teacherNote: r.teacher_note && r.teacher_note.trim() ? r.teacher_note : null,
    aiAssisted: r.ai_assisted === true && !!r.teacher_note?.trim(),
  };
}

export type CreditRow = {
  credit_id: string;
  status: string;
  course_name: string;
  missed_class_name: string;
  missed_on: string | Date;
  valid_until: string | Date | null;
  scheduled_class_name: string | null;
  scheduled_starts_at: string | Date | null;
  scheduled_ends_at: string | Date | null;
  scheduled_on: string | Date | null;
  scheduled_branch_name: string | null;
  scheduled_room_name: string | null;
};

export type PortalMakeupCredit = {
  id: string;
  status: CreditStatus;
  courseName: string;
  /** `yyyy-mm-dd`: the session that was missed. */
  missedOn: string;
  missedClassName: string;
  /** Last usable local day (`yyyy-mm-dd`); null = never expires. */
  validUntil: string | null;
  scheduled: {
    date: string;
    time: string;
    className: string;
    branchName: string | null;
    roomName: string | null;
  } | null;
};

export function toCredit(r: CreditRow, timeZone: string): PortalMakeupCredit {
  const booked = r.scheduled_on && r.scheduled_starts_at && r.scheduled_ends_at && r.scheduled_class_name;
  return {
    id: r.credit_id,
    status: creditStatus(r.status),
    courseName: r.course_name,
    missedOn: dayOf(r.missed_on),
    missedClassName: r.missed_class_name,
    validUntil: r.valid_until ? dayOf(r.valid_until) : null,
    scheduled: booked
      ? {
          date: dayOf(r.scheduled_on!),
          time: timeRange(r.scheduled_starts_at!, r.scheduled_ends_at!, timeZone),
          className: r.scheduled_class_name!,
          branchName: r.scheduled_branch_name,
          roomName: r.scheduled_room_name,
        }
      : null,
  };
}
