import { describe, expect, it } from "vitest";
import { addDays, initialWeek, isoWeekday, localToUtc, mondayOf, monthPeriodEnd, planSessions, replacementSlot, toLocal, totalSessions, type Closure, type PlanSlot } from "./plan";

// Session planning (issue #38): N sessions for a session-based course (AC1), the months sold for
// a month-based one (AC2), closed days of the center or the class's branch skipped and pushed
// to the end (AC3, defaults rows 20 and 28), other branches' closures ignored (AC4), local
// pattern times stored as UTC (AC5), and the sessions still missing after taught ones (AC7).
const HCM = "Asia/Ho_Chi_Minh";
const B1 = "branch-1";
const B2 = "branch-2";
const slot = (weekday: number, startTime: string, endTime: string, timeZone = HCM): PlanSlot => ({ weekday, startTime, endTime, timeZone });
const monWed = [slot(1, "18:00", "19:30"), slot(3, "18:00", "19:30")];
const plan = (over: Partial<Parameters<typeof planSessions>[0]> = {}) =>
  planSessions({ startDate: "2027-01-04", slots: monWed, length: { unit: "sessions", count: 6 }, branchId: B1, closures: [], ...over });
const dates = (p: ReturnType<typeof planSessions>) => p.sessions.map((s) => s.date);

describe("calendar helpers", () => {
  it("adds days across months and years, and gives ISO weekdays", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(isoWeekday("2027-01-04")).toBe(1); // Monday
    expect(isoWeekday("2027-01-10")).toBe(7); // Sunday
  });

  it("a month period ends the day before the same date M months later, or at the end of a shorter month", () => {
    expect(monthPeriodEnd("2027-01-04", 1)).toBe("2027-02-03");
    expect(monthPeriodEnd("2027-01-04", 3)).toBe("2027-04-03");
    expect(monthPeriodEnd("2027-11-15", 2)).toBe("2028-01-14");
    expect(monthPeriodEnd("2027-01-31", 1)).toBe("2027-02-28");
    expect(monthPeriodEnd("2027-03-01", 1)).toBe("2027-03-31");
  });
});

describe("local time to UTC (AC5)", () => {
  it("18:00 in Asia/Ho_Chi_Minh is 11:00 UTC on the same day, and shows as 18:00 again", () => {
    const utc = localToUtc("2027-01-04", "18:00", HCM);
    expect(utc.toISOString()).toBe("2027-01-04T11:00:00.000Z");
    expect(toLocal(utc, HCM)).toEqual({ date: "2027-01-04", weekday: 1, time: "18:00" });
  });

  it("an early-morning class is the previous day in UTC; Ho Chi Minh City has no daylight saving (UTC+7 all year)", () => {
    expect(localToUtc("2027-01-04", "06:30", HCM).toISOString()).toBe("2027-01-03T23:30:00.000Z");
    expect(localToUtc("2027-07-05", "18:00:00", HCM).toISOString()).toBe("2027-07-05T11:00:00.000Z");
  });

  it("zones with daylight saving match Postgres AT TIME ZONE (gap: offset before; overlap: standard time)", () => {
    expect(localToUtc("2026-07-01", "18:00", "Europe/Berlin").toISOString()).toBe("2026-07-01T16:00:00.000Z");
    expect(localToUtc("2026-03-29", "02:30", "Europe/Berlin").toISOString()).toBe("2026-03-29T01:30:00.000Z");
    expect(localToUtc("2026-10-25", "02:30", "Europe/Berlin").toISOString()).toBe("2026-10-25T01:30:00.000Z");
    expect(localToUtc("2026-03-08", "02:30", "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(localToUtc("2026-11-01", "01:30", "America/New_York").toISOString()).toBe("2026-11-01T06:30:00.000Z");
  });
});

describe("session-based course (AC1)", () => {
  it("exactly N sessions in date order, numbered 1..N, on the pattern days from the start date", () => {
    const p = plan();
    expect(p.total).toBe(6);
    expect(p.closedDaysSkipped).toBe(0);
    expect(p.sessions.map((s) => s.sequenceNo)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(dates(p)).toEqual(["2027-01-04", "2027-01-06", "2027-01-11", "2027-01-13", "2027-01-18", "2027-01-20"]);
    expect(p.sessions[0]).toEqual({
      sequenceNo: 1,
      date: "2027-01-04",
      weekday: 1,
      startTime: "18:00",
      endTime: "19:30",
      startsAt: new Date("2027-01-04T11:00:00Z"),
      endsAt: new Date("2027-01-04T12:30:00Z"),
    });
  });

  it("a start date between pattern days begins at the next pattern day", () => {
    expect(dates(plan({ startDate: "2027-01-05", length: { unit: "sessions", count: 2 } }))).toEqual(["2027-01-06", "2027-01-11"]);
  });

  it("several slots in a week, two on one day, come in time order whatever order they were entered in", () => {
    const p = plan({
      slots: [slot(6, "09:30", "11:00"), slot(2, "18:00", "19:30"), slot(6, "08:00", "09:30")],
      length: { unit: "sessions", count: 5 },
    });
    expect(p.sessions.map((s) => `${s.date} ${s.startTime}`)).toEqual([
      "2027-01-05 18:00",
      "2027-01-09 08:00",
      "2027-01-09 09:30",
      "2027-01-12 18:00",
      "2027-01-16 08:00",
    ]);
    expect(p.sessions.map((s) => s.sequenceNo)).toEqual([1, 2, 3, 4, 5]);
  });

  it("stops in the middle of a day when the count is reached", () => {
    const p = plan({ slots: [slot(6, "08:00", "09:30"), slot(6, "09:30", "11:00")], startDate: "2027-01-09", length: { unit: "sessions", count: 3 } });
    expect(p.sessions.map((s) => `${s.date} ${s.startTime}`)).toEqual(["2027-01-09 08:00", "2027-01-09 09:30", "2027-01-16 08:00"]);
  });
});

describe("closed days (AC3, AC4)", () => {
  const centre: Closure = { branchId: null, startDate: "2027-01-06", endDate: "2027-01-06" };
  const ownBranch: Closure = { branchId: B1, startDate: "2027-01-11", endDate: "2027-01-13" };
  const otherBranch: Closure = { branchId: B2, startDate: "2027-01-04", endDate: "2027-01-20" };

  it("a center-wide closure on a pattern day skips it; the count stays and the last session moves", () => {
    const p = plan({ closures: [centre] });
    expect(p.sessions).toHaveLength(6);
    expect(dates(p)).toEqual(["2027-01-04", "2027-01-11", "2027-01-13", "2027-01-18", "2027-01-20", "2027-01-25"]);
    expect(p.sessions.map((s) => s.sequenceNo)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(p.closedDaysSkipped).toBe(1);
  });

  it("a closure of the class's branch over several days skips every pattern day in it (dates inclusive)", () => {
    const p = plan({ closures: [centre, ownBranch] });
    expect(dates(p)).toEqual(["2027-01-04", "2027-01-18", "2027-01-20", "2027-01-25", "2027-01-27", "2027-02-01"]);
    expect(p.closedDaysSkipped).toBe(3);
  });

  it("a closure of another branch does not affect the class", () => {
    expect(dates(plan({ closures: [otherBranch] }))).toEqual(dates(plan()));
    expect(plan({ closures: [otherBranch] }).closedDaysSkipped).toBe(0);
  });

  it("closures outside the walk, or on days without a slot, are not counted", () => {
    const p = plan({ closures: [{ branchId: null, startDate: "2027-01-05", endDate: "2027-01-05" }, { branchId: null, startDate: "2027-06-01", endDate: "2027-06-30" }] });
    expect(dates(p)).toEqual(dates(plan()));
    expect(p.closedDaysSkipped).toBe(0);
  });

  it("two overlapping closures on the same day skip it once", () => {
    const p = plan({
      closures: [
        { branchId: null, startDate: "2027-01-06", endDate: "2027-01-06" },
        { branchId: B1, startDate: "2027-01-05", endDate: "2027-01-07" },
      ],
    });
    expect(dates(p)).toEqual(["2027-01-04", "2027-01-11", "2027-01-13", "2027-01-18", "2027-01-20", "2027-01-25"]);
    expect(p.closedDaysSkipped).toBe(1);
  });

  it("refuses a course without its number of sessions or months instead of planning none", () => {
    expect(() => plan({ length: { unit: "sessions", count: 0 } })).toThrow(/no session count/);
    expect(() => plan({ length: { unit: "months", months: 0 } })).toThrow(/no month count/);
  });

  it("a closed day with two slots skips both and counts one day", () => {
    const p = plan({
      slots: [slot(6, "08:00", "09:30"), slot(6, "09:30", "11:00")],
      startDate: "2027-01-09",
      length: { unit: "sessions", count: 2 },
      closures: [{ branchId: null, startDate: "2027-01-09", endDate: "2027-01-09" }],
    });
    expect(p.sessions.map((s) => `${s.date} ${s.startTime}`)).toEqual(["2027-01-16 08:00", "2027-01-16 09:30"]);
    expect(p.closedDaysSkipped).toBe(1);
  });
});

describe("month-based course (AC2, defaults row 28)", () => {
  it("one session per pattern slot from the start date to the day before the same date M months later", () => {
    // 04/01–03/02/2027: Mondays 4, 11, 18, 25, 1; Wednesdays 6, 13, 20, 27, 3.
    const p = plan({ length: { unit: "months", months: 1 } });
    expect(p.total).toBe(10);
    expect(dates(p)).toEqual([
      "2027-01-04",
      "2027-01-06",
      "2027-01-11",
      "2027-01-13",
      "2027-01-18",
      "2027-01-20",
      "2027-01-25",
      "2027-01-27",
      "2027-02-01",
      "2027-02-03",
    ]);
    expect(totalSessions("2027-01-04", monWed, { unit: "months", months: 3 })).toBe(26);
  });

  it("closed days in the period are pushed to the end, continuing the pattern after the period", () => {
    const p = plan({ length: { unit: "months", months: 1 }, closures: [{ branchId: B1, startDate: "2027-01-11", endDate: "2027-01-13" }] });
    expect(p.sessions).toHaveLength(10);
    expect(dates(p).slice(-3)).toEqual(["2027-02-03", "2027-02-08", "2027-02-10"]);
    expect(p.closedDaysSkipped).toBe(2);
  });
});

describe("after taught sessions (AC7)", () => {
  it("plans only the missing sessions, after the last kept one, numbered after it", () => {
    const kept = { count: 2, lastStartsAt: new Date("2027-01-06T11:00:00Z") };
    const p = plan({ kept });
    expect(p.total).toBe(6);
    expect(p.sessions.map((s) => [s.sequenceNo, s.date])).toEqual([
      [3, "2027-01-11"],
      [4, "2027-01-13"],
      [5, "2027-01-18"],
      [6, "2027-01-20"],
    ]);
  });

  it("kept sessions in the middle of the plan: new ones come after the last kept one, numbered with the free numbers up to N", () => {
    // Sessions 1 and 4 kept (4 = 13/01); 2 and 3 were replaced. New: 18, 20, 25, 27/01.
    const p = plan({ kept: { count: 2, lastStartsAt: new Date("2027-01-13T11:00:00Z"), sequenceNos: [1, 4] } });
    expect(p.sessions.map((s) => [s.sequenceNo, s.date])).toEqual([
      [2, "2027-01-18"],
      [3, "2027-01-20"],
      [5, "2027-01-25"],
      [6, "2027-01-27"],
    ]);
    // Without their numbers, kept ones are taken as 1 .. count: new ones are count + 1 .. N.
    expect(plan({ kept: { count: 2, lastStartsAt: new Date("2027-01-13T11:00:00Z") } }).sessions.map((s) => s.sequenceNo)).toEqual([3, 4, 5, 6]);
  });

  it("closed days before the last kept session are not counted; nothing is planned when all are kept", () => {
    const kept = { count: 2, lastStartsAt: new Date("2027-01-11T11:00:00Z") };
    const p = plan({ kept, closures: [{ branchId: null, startDate: "2027-01-06", endDate: "2027-01-06" }] });
    expect(p.closedDaysSkipped).toBe(0);
    expect(p.sessions[0]).toMatchObject({ sequenceNo: 3, date: "2027-01-13" });
    expect(plan({ kept: { count: 6, lastStartsAt: new Date("2027-01-20T11:00:00Z") } }).sessions).toEqual([]);
  });
});

it("refuses to walk forever when every pattern day is closed", () => {
  expect(() => plan({ closures: [{ branchId: null, startDate: "2027-01-01", endDate: "2099-12-31" }] })).toThrow(/does not end/);
});

describe("class calendar weeks (AC6)", () => {
  it("weeks start on Monday", () => {
    expect(mondayOf("2027-01-04")).toBe("2027-01-04");
    expect(mondayOf("2027-01-10")).toBe("2027-01-04");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
  });

  it("opens on today's week while the class runs, else the next session's week, else the last one's", () => {
    const sessions = ["2027-01-04", "2027-01-06", "2027-02-01", "2027-02-03"];
    expect(initialWeek(sessions, "2027-01-20")).toBe("2027-01-18");
    expect(initialWeek(sessions, "2026-12-07")).toBe("2027-01-04");
    expect(initialWeek(sessions, "2027-03-01")).toBe("2027-02-01");
    expect(initialWeek([], "2027-03-01")).toBeNull();
  });
});

describe("replacement slot (#101)", () => {
  const after = (date: string, time = "18:00") => localToUtc(date, time, HCM);
  const next = (over: Partial<Parameters<typeof replacementSlot>[0]> = {}) =>
    replacementSlot({ after: after("2027-01-06"), slots: monWed, branchId: B1, closures: [], ...over });

  it("takes the first pattern slot strictly after the last session", () => {
    // Wednesday 18:00 is the last session: the next slot is Monday.
    expect(next()?.date).toBe("2027-01-11");
    expect(next()?.startsAt.toISOString()).toBe("2027-01-11T11:00:00.000Z");
    expect(next()?.endsAt.toISOString()).toBe("2027-01-11T12:30:00.000Z");
    // Monday 18:00 is the last: the same week's Wednesday.
    expect(next({ after: after("2027-01-04") })?.date).toBe("2027-01-06");
  });

  it("with two slots on one day, picks the later slot of the same day first", () => {
    const slots = [slot(1, "08:00", "09:30"), slot(1, "18:00", "19:30"), slot(4, "18:00", "19:30")];
    expect(next({ slots, after: after("2027-01-04", "08:00") })).toMatchObject({ date: "2027-01-04", startTime: "18:00" });
    expect(next({ slots, after: after("2027-01-04", "18:00") })).toMatchObject({ date: "2027-01-07", startTime: "18:00" });
  });

  it("skips days closed for the center or the branch, and ignores other branches' closures", () => {
    const closures: Closure[] = [{ branchId: null, startDate: "2027-01-11", endDate: "2027-01-12" }];
    expect(next({ closures })?.date).toBe("2027-01-13");
    expect(next({ closures: [{ branchId: B1, startDate: "2027-01-11", endDate: "2027-01-13" }] })?.date).toBe("2027-01-18");
    expect(next({ closures: [{ branchId: B2, startDate: "2027-01-11", endDate: "2027-01-13" }] })?.date).toBe("2027-01-11");
  });

  it("skips starts the class already has (a cancelled session keeps its start)", () => {
    expect(next({ taken: [after("2027-01-11")] })?.date).toBe("2027-01-13");
  });

  it("is null when the pattern has no slot", () => {
    expect(next({ slots: [] })).toBeNull();
  });
});

describe("planSessions of a class imported while running (#177)", () => {
  const slots = [{ weekday: 1, startTime: "18:00", endTime: "19:30", timeZone: "Asia/Ho_Chi_Minh" }];
  it("walks from the save day and numbers after the lessons already held", () => {
    // 2026-01-05 is a Monday; 3 lessons were held, the walk starts on 2026-01-19.
    const plan = planSessions({
      startDate: "2026-01-05",
      from: "2026-01-19",
      slots,
      length: { unit: "sessions", count: 5 },
      branchId: "b",
      closures: [],
      kept: { count: 3, lastStartsAt: new Date(0) },
    });
    expect(plan.sessions.map((s) => [s.sequenceNo, s.date])).toEqual([
      [4, "2026-01-19"],
      [5, "2026-01-26"],
    ]);
    expect(plan.total).toBe(5);
  });
  it("plans nothing when no lesson is left", () => {
    const plan = planSessions({
      startDate: "2026-01-05",
      from: "2026-03-02",
      slots,
      length: { unit: "sessions", count: 3 },
      branchId: "b",
      closures: [],
      kept: { count: 3, lastStartsAt: new Date(0) },
    });
    expect(plan.sessions).toEqual([]);
  });
  it("ignores a from date before the start date", () => {
    const plan = planSessions({ startDate: "2026-01-05", from: "2025-12-01", slots, length: { unit: "sessions", count: 1 }, branchId: "b", closures: [] });
    expect(plan.sessions[0].date).toBe("2026-01-05");
  });
});
