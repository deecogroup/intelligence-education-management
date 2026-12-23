import { describe, expect, it } from "vitest";
import { buildCalendarRows, dayList, daySegments, effectiveTeacherId, itemsByDay, parseCalendarView, type BuildInput, type RawSession } from "./calendar-rules";

const TZ = "Asia/Ho_Chi_Minh";
// Monday 2027-01-04, local 18:00-19:30 is 11:00-12:30 UTC.
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+07:00`);
const session = (over: Partial<RawSession> & { id: string }): RawSession => ({
  classId: "c1",
  classCode: "AA-1",
  className: "Lớp A (Mẫu)",
  sequenceNo: 1,
  roomId: "r1",
  roomName: "Phòng 1",
  teacherId: "t1",
  teacherName: "Giáo viên Một (Mẫu)",
  substituteId: null,
  substituteName: null,
  startsAt: at("2027-01-04", "18:00"),
  endsAt: at("2027-01-04", "19:30"),
  status: "scheduled",
  version: 1,
  hasAttendance: false,
  ...over,
});
const base = (over: Partial<BuildInput> = {}): BuildInput => ({
  view: "room",
  timeZone: TZ,
  rooms: [
    { id: "r2", name: "Phòng 2", isActive: true },
    { id: "r1", name: "Phòng 1", isActive: true },
    { id: "r3", name: "Phòng cũ", isActive: false },
  ],
  teachers: [
    { id: "t2", fullName: "Bình (Mẫu)" },
    { id: "t1", fullName: "An (Mẫu)" },
  ],
  sessions: [],
  bookings: [],
  busy: [],
  ...over,
});

describe("parseCalendarView", () => {
  it("accepts the three views and falls back to room", () => {
    expect(parseCalendarView("teacher")).toBe("teacher");
    expect(parseCalendarView(["class", "room"])).toBe("class");
    expect(parseCalendarView("nope")).toBe("room");
    expect(parseCalendarView(undefined)).toBe("room");
  });
});

describe("buildCalendarRows (#140)", () => {
  it("room view: active rooms by name, an inactive one only when used, sessions at their local day and time", () => {
    const rows = buildCalendarRows(base({ sessions: [session({ id: "s1" })] }));
    expect(rows.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(rows[0].items).toEqual([expect.objectContaining({ kind: "session", id: "s1", date: "2027-01-04", weekday: 1, startTime: "18:00", endTime: "19:30" })]);
    const used = buildCalendarRows(base({ sessions: [session({ id: "s1", roomId: "r3", roomName: "Phòng cũ" })] }));
    expect(used.map((r) => r.id)).toContain("r3");
  });

  it("room view: a session without a room goes to a last line, bookings sit in their room", () => {
    const rows = buildCalendarRows(
      base({
        sessions: [session({ id: "s1", roomId: null, roomName: null })],
        bookings: [{ id: "b1", roomId: "r2", roomName: "Phòng 2", purpose: "meeting", peopleCount: 4, teacherId: null, teacherName: null, startsAt: at("2027-01-05", "09:00"), endsAt: at("2027-01-05", "10:00") }],
      }),
    );
    expect(rows.at(-1)?.id).toBe("none");
    expect(rows.at(-1)?.items.map((i) => i.id)).toEqual(["s1"]);
    expect(rows.find((r) => r.id === "r2")?.items).toEqual([expect.objectContaining({ kind: "booking", id: "b1", date: "2027-01-05", startTime: "09:00" })]);
  });

  it("teacher view: the substitute runs the session, not the class teacher; bookings and other-branch busy time join their teacher", () => {
    const sub = session({ id: "s1", substituteId: "t2", substituteName: "Bình (Mẫu)" });
    expect(effectiveTeacherId(sub)).toBe("t2");
    const rows = buildCalendarRows(
      base({
        view: "teacher",
        sessions: [sub, session({ id: "s2", startsAt: at("2027-01-06", "18:00"), endsAt: at("2027-01-06", "19:30") })],
        bookings: [{ id: "b1", roomId: "r1", roomName: "Phòng 1", purpose: "trial", peopleCount: 2, teacherId: "t1", teacherName: "An (Mẫu)", startsAt: at("2027-01-05", "09:00"), endsAt: at("2027-01-05", "10:00") }],
        busy: [
          { id: "x1", teacherId: "t1", startsAt: at("2027-01-08", "17:30"), endsAt: at("2027-01-08", "19:00") },
          { id: "x2", teacherId: "gone", startsAt: at("2027-01-08", "17:30"), endsAt: at("2027-01-08", "19:00") },
        ],
      }),
    );
    expect(rows.map((r) => r.id)).toEqual(["t1", "t2"]); // by name: An, Bình
    expect(rows[1].items.map((i) => i.id)).toEqual(["s1"]);
    expect(rows[0].items.map((i) => `${i.kind}:${i.id}`)).toEqual(["booking:b1", "session:s2", "busy:x1"]);
    const busy = rows[0].items.at(-1)!;
    expect(Object.keys(busy).sort()).toEqual(["date", "endTime", "id", "kind", "startTime", "teacherId", "weekday"]);
  });

  it("teacher view: a session without a teacher goes to a last line", () => {
    const rows = buildCalendarRows(base({ view: "teacher", sessions: [session({ id: "s1", teacherId: null, teacherName: null })] }));
    expect(rows.at(-1)).toMatchObject({ id: "none", items: [expect.objectContaining({ id: "s1" })] });
  });

  it("class view: only classes with a session, ordered by name; items by day and time", () => {
    const rows = buildCalendarRows(
      base({
        view: "class",
        sessions: [
          session({ id: "s2", classId: "c2", className: "Lớp B", classCode: "BB-1" }),
          session({ id: "s3", startsAt: at("2027-01-06", "08:00"), endsAt: at("2027-01-06", "09:00") }),
          session({ id: "s1" }),
        ],
      }),
    );
    expect(rows.map((r) => r.id)).toEqual(["c1", "c2"]);
    expect(rows[0].items.map((i) => i.id)).toEqual(["s1", "s3"]);
    expect(rows[0].sublabel).toBe("AA-1");
  });

  it("a session late in the evening stays on its local day, not the UTC day", () => {
    const rows = buildCalendarRows(base({ sessions: [session({ id: "s1", startsAt: at("2027-01-04", "06:30"), endsAt: at("2027-01-04", "07:30") })] }));
    expect(rows[0].items[0]).toMatchObject({ date: "2027-01-04", startTime: "06:30" }); // 23:30 UTC the day before
  });
});

describe("itemsByDay and dayList", () => {
  const days = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
  const rows = buildCalendarRows(
    base({
      sessions: [session({ id: "s1" }), session({ id: "s2", roomId: "r2", roomName: "Phòng 2", startsAt: at("2027-01-04", "08:00"), endsAt: at("2027-01-04", "09:00") }), session({ id: "s3", startsAt: at("2027-01-10", "08:00"), endsAt: at("2027-01-10", "09:00") })],
    }),
  );
  it("every day of the week is present, empty or not", () => {
    const byDay = itemsByDay(rows[0].items, days);
    expect([...byDay.keys()]).toEqual(days);
    expect(byDay.get("2027-01-04")?.map((i) => i.id)).toEqual(["s1"]);
    expect(byDay.get("2027-01-05")).toEqual([]);
  });
  it("the phone list has the day's items in time order with their line", () => {
    const list = dayList(rows, days);
    expect(list).toHaveLength(7);
    expect(list[0].entries.map((e) => [e.item.id, e.row.id])).toEqual([["s2", "r2"], ["s1", "r1"]]);
    expect(list[6].entries.map((e) => e.item.id)).toEqual(["s3"]);
    expect(list[3].entries).toEqual([]);
  });
});

describe("approved leave at this branch (#375)", () => {
  const days = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
  it("is drawn as a leave block on the teacher's line, one piece per day, never in the other views", () => {
    const leave = [{ id: "l1", teacherId: "t1", startsAt: at("2027-01-05", "00:00"), endsAt: at("2027-01-07", "00:00") }];
    const rows = buildCalendarRows(base({ view: "teacher", days, leave }));
    expect(rows.find((r) => r.id === "t1")?.items.map((i) => [i.kind, i.date, i.startTime, i.endTime])).toEqual([
      ["leave", "2027-01-05", "00:00", "24:00"],
      ["leave", "2027-01-06", "00:00", "24:00"],
    ]);
    for (const view of ["room", "class"] as const) {
      expect(buildCalendarRows(base({ view, days, leave })).flatMap((r) => r.items).filter((i) => i.kind === "leave")).toEqual([]);
    }
  });
  it("a part-day leave keeps its hours; a leave of a teacher with no line here is dropped", () => {
    const rows = buildCalendarRows(
      base({
        view: "teacher",
        days,
        leave: [
          { id: "l1", teacherId: "t1", startsAt: at("2027-01-05", "13:00"), endsAt: at("2027-01-05", "17:30") },
          { id: "l2", teacherId: "nobody", startsAt: at("2027-01-05", "13:00"), endsAt: at("2027-01-05", "17:30") },
        ],
      }),
    );
    expect(rows.find((r) => r.id === "t1")?.items.map((i) => [i.kind, i.startTime, i.endTime])).toEqual([["leave", "13:00", "17:30"]]);
    expect(rows.some((r) => r.id === "nobody")).toBe(false);
  });
});

describe("daySegments (a leave is one busy slot of several days)", () => {
  const days = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
  it("splits a span into one piece per local day, clipped to the week", () => {
    const pieces = daySegments(at("2027-01-03", "00:00"), at("2027-01-06", "00:00"), TZ, days); // Sunday 00:00 to Wednesday 00:00
    expect(pieces.map((p) => [p.date, p.startTime, p.endTime])).toEqual([
      ["2027-01-04", "00:00", "24:00"],
      ["2027-01-05", "00:00", "24:00"],
    ]);
  });
  it("keeps the real times on the first and last day, and one day as it is", () => {
    expect(daySegments(at("2027-01-04", "22:00"), at("2027-01-05", "02:00"), TZ).map((p) => [p.date, p.startTime, p.endTime])).toEqual([
      ["2027-01-04", "22:00", "24:00"],
      ["2027-01-05", "00:00", "02:00"],
    ]);
    expect(daySegments(at("2027-01-04", "17:30"), at("2027-01-04", "19:00"), TZ).map((p) => [p.date, p.startTime, p.endTime])).toEqual([["2027-01-04", "17:30", "19:00"]]);
  });
  it("busy time of a multi-day leave shows on each day of the teacher's line", () => {
    const rows = buildCalendarRows(base({ view: "teacher", days, busy: [{ id: "x1", teacherId: "t1", startsAt: at("2027-01-05", "00:00"), endsAt: at("2027-01-08", "00:00") }] }));
    expect(rows.find((r) => r.id === "t1")?.items.map((i) => i.date)).toEqual(["2027-01-05", "2027-01-06", "2027-01-07"]);
  });
});
