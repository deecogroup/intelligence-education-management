// Weekly calendar (issue #140): wire types and the pure grouping of one branch-week of rows into
// the lines of a room, teacher or class view. No server code and no I/O, so the screen and the
// unit tests (./calendar-rules.test.ts) import it directly.
import { addDays, isoWeekday, toLocal } from "@/features/classes/plan";
import type { RoomBookingPurpose } from "@/features/room-bookings/types";

export const CALENDAR_VIEWS = ["room", "teacher", "class"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
export const DEFAULT_CALENDAR_VIEW: CalendarView = "room";

export function parseCalendarView(value: unknown): CalendarView {
  const v = Array.isArray(value) ? value[0] : value;
  return CALENDAR_VIEWS.find((x) => x === v) ?? DEFAULT_CALENDAR_VIEW;
}

type When = {
  /** Local date `YYYY-MM-DD` and `HH:mm` times in the tenant's time zone. */
  date: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

export type CalendarSessionItem = When & {
  kind: "session";
  id: string;
  classId: string;
  classCode: string;
  className: string;
  sequenceNo: number;
  roomId: string | null;
  roomName: string | null;
  teacherId: string | null;
  teacherName: string | null;
  substituteId: string | null;
  substituteName: string | null;
  status: "scheduled" | "moved" | "taught" | "cancelled";
  version: number;
  /** Attendance is recorded: the session editor cannot move or cancel it (#101). */
  hasAttendance: boolean;
};
export type CalendarBookingItem = When & {
  kind: "booking";
  id: string;
  roomId: string;
  roomName: string | null;
  purpose: RoomBookingPurpose;
  peopleCount: number;
  teacherId: string | null;
  teacherName: string | null;
};
/** A teacher's time at another branch (or on leave there), or leave at this branch for roles that cannot read leave: times only, never the class, branch or reason (defaults row 35). */
export type CalendarBusyItem = When & { kind: "busy"; id: string; teacherId: string };
/** A teacher's approved leave at this branch (#375): times only, drawn as "Nghỉ"; the reason is never read. */
export type CalendarLeaveItem = When & { kind: "leave"; id: string; teacherId: string };
export type CalendarItem = CalendarSessionItem | CalendarBookingItem | CalendarBusyItem | CalendarLeaveItem;

export type CalendarRow = {
  /** Room, teacher or class id; `none` for the line of sessions without a room or teacher. */
  id: string;
  label: string;
  /** Second line: a room's capacity is not needed; a class's code, a teacher's nothing. */
  sublabel: string | null;
  items: CalendarItem[];
};

export type WeeklyCalendar = {
  branchId: string;
  view: CalendarView;
  /** Local Monday, `YYYY-MM-DD`. */
  weekStart: string;
  timeZone: string;
  /** Local dates of the week that are closed (holidays, closures): shown, not blocking. */
  closedDays: string[];
  rows: CalendarRow[];
  /** Planner at this branch: a click on a session may open the session editor (needs the feature on). */
  canPlan: boolean;
  /** Reads leave at this branch: approved leave is drawn as "Nghỉ" (others see leave only as a neutral busy block). */
  showsAbsence: boolean;
};

/** Raw rows as the service reads them (instants are UTC). */
export type RawSession = {
  id: string;
  classId: string;
  classCode: string;
  className: string;
  sequenceNo: number;
  roomId: string | null;
  roomName: string | null;
  teacherId: string | null;
  teacherName: string | null;
  substituteId: string | null;
  substituteName: string | null;
  startsAt: Date;
  endsAt: Date;
  status: CalendarSessionItem["status"];
  version: number;
  hasAttendance: boolean;
};
export type RawBooking = {
  id: string;
  roomId: string;
  roomName: string | null;
  purpose: RoomBookingPurpose;
  peopleCount: number;
  teacherId: string | null;
  teacherName: string | null;
  startsAt: Date;
  endsAt: Date;
};
export type RawBusy = { id: string; teacherId: string; startsAt: Date; endsAt: Date };
/** An approved leave part of this branch (the caller's row-level security decides who reads these). */
export type RawLeave = { id: string; teacherId: string; startsAt: Date; endsAt: Date };

export type BuildInput = {
  view: CalendarView;
  timeZone: string;
  rooms: { id: string; name: string; isActive: boolean }[];
  teachers: { id: string; fullName: string }[];
  sessions: RawSession[];
  bookings: RawBooking[];
  busy: RawBusy[];
  /** Approved leave at this branch, teacher view only; omitted or empty for roles that do not read leave. */
  leave?: RawLeave[];
  /** The week's local dates: busy and booking pieces outside them are dropped. */
  days?: readonly string[];
};

/**
 * #553 (defaults row 35): the busy slots of THIS branch that are neither one of its sessions nor one of its
 * teacher bookings are leave. Sales and accountants cannot read leave, but may see that the teacher is busy;
 * the slot has no type or reason in it. A slot is a session's or booking's when teacher, start and end are
 * equal (a cancelled session has no slot; the effective teacher is the substitute when there is one).
 * A leave that spans two branches has one slot per branch with the same times: a slot equal to one already in
 * `shown` (the other-branch slots) is dropped, so the teacher gets one "Bận" block, not two.
 * CONDITION: this inference holds only while sessions, teacher bookings and approved leave parts are the sole
 * writers of `teacher_busy_slot`; a fourth source must revisit it (see the Calendar contract, #140).
 */
export function sameBranchLeaveAsBusy(
  slots: readonly RawBusy[],
  sessions: readonly Pick<RawSession, "teacherId" | "substituteId" | "startsAt" | "endsAt" | "status">[],
  bookings: readonly Pick<RawBooking, "teacherId" | "startsAt" | "endsAt">[],
  shown: readonly RawBusy[] = [],
): RawBusy[] {
  const key = (teacherId: string | null, a: Date, b: Date) => `${teacherId}|${a.getTime()}|${b.getTime()}`;
  const known = new Set<string>();
  for (const s of sessions) if (s.status !== "cancelled") known.add(key(effectiveTeacherId(s), s.startsAt, s.endsAt));
  for (const b of bookings) known.add(key(b.teacherId, b.startsAt, b.endsAt));
  for (const x of shown) known.add(key(x.teacherId, x.startsAt, x.endsAt));
  return slots.filter((x) => {
    const k = key(x.teacherId, x.startsAt, x.endsAt);
    if (known.has(k)) return false;
    known.add(k);
    return true;
  });
}

const NONE = "none";
const collator = new Intl.Collator("vi");

/**
 * One piece per local day a span touches, clipped to `days` when given: a leave is one busy slot
 * of several days, a booking may run past midnight. A piece that continues into the next day ends
 * at `24:00`; one that continued from the day before starts at `00:00`.
 */
export function daySegments(startsAt: Date, endsAt: Date, timeZone: string, days?: readonly string[]): When[] {
  const first = toLocal(startsAt, timeZone);
  const end = toLocal(endsAt, timeZone);
  // The last instant of the span decides the last day: an end exactly at midnight belongs to the day before.
  const lastDate = toLocal(new Date(Math.max(startsAt.getTime(), endsAt.getTime() - 1)), timeZone).date;
  const out: When[] = [];
  for (let date = first.date; date <= lastDate; date = addDays(date, 1)) {
    if (days && !days.includes(date)) continue;
    out.push({
      date,
      weekday: isoWeekday(date),
      startTime: date === first.date ? first.time : "00:00",
      endTime: date === lastDate && end.date === date ? end.time : "24:00",
    });
  }
  return out;
}

const when = (startsAt: Date, endsAt: Date, timeZone: string): When => {
  const s = toLocal(startsAt, timeZone);
  return { date: s.date, weekday: s.weekday, startTime: s.time, endTime: toLocal(endsAt, timeZone).time };
};

/** The teacher who runs the session: the substitute when there is one. */
export const effectiveTeacherId = (s: { teacherId: string | null; substituteId: string | null }) => s.substituteId ?? s.teacherId;

const bookingItem = (b: RawBooking, w: When): CalendarBookingItem => ({
  kind: "booking",
  id: b.id,
  roomId: b.roomId,
  roomName: b.roomName,
  purpose: b.purpose,
  peopleCount: b.peopleCount,
  teacherId: b.teacherId,
  teacherName: b.teacherName,
  ...w,
});

const byTime = (a: CalendarItem, b: CalendarItem) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime) || a.id.localeCompare(b.id);

/**
 * The lines of the calendar for one view.
 * - room: every active room (inactive ones only when used), with its sessions and booked
 *   bookings; sessions without a room on a last line.
 * - teacher: every active teacher of the branch, with the sessions they run (the substitute, when
 *   there is one), the bookings they lead, their time at other branches as busy and their approved
 *   leave at this branch as leave (#375); sessions
 *   without a teacher on a last line.
 * - class: every class that has a session in the week, with its sessions.
 * Items are ordered by day and time; lines by name.
 */
export function buildCalendarRows(input: BuildInput): CalendarRow[] {
  const { view, timeZone } = input;
  const sessionItems: CalendarSessionItem[] = input.sessions.map((s) => ({
    kind: "session",
    id: s.id,
    classId: s.classId,
    classCode: s.classCode,
    className: s.className,
    sequenceNo: s.sequenceNo,
    roomId: s.roomId,
    roomName: s.roomName,
    teacherId: s.teacherId,
    teacherName: s.teacherName,
    substituteId: s.substituteId,
    substituteName: s.substituteName,
    status: s.status,
    version: s.version,
    hasAttendance: s.hasAttendance,
    ...when(s.startsAt, s.endsAt, timeZone),
  }));
  const rows = new Map<string, CalendarRow>();
  const line = (id: string, label: string, sublabel: string | null = null) => {
    if (!rows.has(id)) rows.set(id, { id, label, sublabel, items: [] });
    return rows.get(id)!;
  };
  // Sessions that are not cancelled hold their room and teacher; a cancelled one stays visible on its line.
  if (view === "room") {
    const used = new Set<string>();
    for (const s of sessionItems) if (s.roomId) used.add(s.roomId);
    for (const b of input.bookings) used.add(b.roomId);
    for (const r of input.rooms) if (r.isActive || used.has(r.id)) line(r.id, r.name);
    for (const s of sessionItems) (s.roomId ? line(s.roomId, s.roomName ?? "") : line(NONE, "")).items.push(s);
    for (const b of input.bookings) for (const w of daySegments(b.startsAt, b.endsAt, timeZone, input.days)) line(b.roomId, b.roomName ?? "").items.push(bookingItem(b, w));
  } else if (view === "teacher") {
    for (const t of input.teachers) line(t.id, t.fullName);
    for (const s of sessionItems) {
      const id = effectiveTeacherId(s);
      const name = s.substituteId ? s.substituteName : s.teacherName;
      (id ? line(id, name ?? "") : line(NONE, "")).items.push(s);
    }
    for (const b of input.bookings) {
      if (!b.teacherId) continue;
      for (const w of daySegments(b.startsAt, b.endsAt, timeZone, input.days)) line(b.teacherId, b.teacherName ?? "").items.push(bookingItem(b, w));
    }
    for (const x of input.busy) {
      const row = rows.get(x.teacherId);
      if (row) for (const w of daySegments(x.startsAt, x.endsAt, timeZone, input.days)) row.items.push({ kind: "busy", id: x.id, teacherId: x.teacherId, ...w });
    }
    for (const x of input.leave ?? []) {
      const row = rows.get(x.teacherId);
      if (row) for (const w of daySegments(x.startsAt, x.endsAt, timeZone, input.days)) row.items.push({ kind: "leave", id: x.id, teacherId: x.teacherId, ...w });
    }
  } else {
    for (const s of sessionItems) line(s.classId, s.className, s.classCode).items.push(s);
  }
  const named = [...rows.values()].filter((r) => r.id !== NONE).sort((a, b) => collator.compare(a.label, b.label) || a.id.localeCompare(b.id));
  const none = rows.get(NONE);
  const out = none && none.items.length > 0 ? [...named, none] : named;
  for (const r of out) r.items.sort(byTime);
  return out;
}

/** The seven days of the week for one line: items per local date (every date present, possibly empty). */
export function itemsByDay(items: readonly CalendarItem[], days: readonly string[]): Map<string, CalendarItem[]> {
  const map = new Map<string, CalendarItem[]>(days.map((d) => [d, []]));
  for (const item of items) map.get(item.date)?.push(item);
  return map;
}

/** The day-by-day list of the phone layout: per day, its items with the line they belong to. */
export function dayList(rows: readonly CalendarRow[], days: readonly string[]): { date: string; entries: { row: CalendarRow; item: CalendarItem }[] }[] {
  const out = days.map((date) => ({ date, entries: [] as { row: CalendarRow; item: CalendarItem }[] }));
  const index = new Map(out.map((d) => [d.date, d]));
  for (const row of rows) for (const item of row.items) index.get(item.date)?.entries.push({ row, item });
  for (const d of out) d.entries.sort((a, b) => byTime(a.item, b.item) || collator.compare(a.row.label, b.row.label));
  return out;
}
