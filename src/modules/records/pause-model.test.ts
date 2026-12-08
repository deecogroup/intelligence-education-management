import { describe, expect, it } from "vitest";
import { addDays, addMonths, monthCourseLastDay, pauseLengthDays, pausedDays, pausesForMoneyRules, plannedEndDate, sessionsLeftOf } from "./pause-model";

describe("calendar helpers", () => {
  it("adds months and clamps the day like Postgres", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-11-15", 3)).toBe("2028-02-15");
    expect(addMonths("2027-03-10", 12)).toBe("2028-03-10");
  });
  it("the last day of a month course is start + months - 1 day", () => {
    expect(monthCourseLastDay("2027-01-01", 3)).toBe("2027-03-31");
    expect(monthCourseLastDay("2027-01-15", 1)).toBe("2027-02-14");
  });
  it("counts both ends of a pause", () => {
    expect(pauseLengthDays("2027-02-01", "2027-02-01")).toBe(1);
    expect(pauseLengthDays("2027-02-27", "2027-03-02")).toBe(4);
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
  });
  it("sums the days of several pauses", () => {
    expect(pausedDays([{ startsOn: "2027-02-01", endsOn: "2027-02-10" }, { startsOn: "2027-03-01", endsOn: "2027-03-05" }])).toBe(15);
    expect(pausedDays([])).toBe(0);
  });
});

describe("plannedEndDate", () => {
  const base = { billingUnit: "months" as const, status: "active", startDate: "2027-01-01", monthCount: 3, storedEndDate: null, extendMonthCourses: true };
  const pauses = [{ startsOn: "2027-02-01", endsOn: "2027-02-10" }];
  it("moves a month course by the paused days", () => {
    expect(plannedEndDate({ ...base, pauses })).toBe("2027-04-10");
  });
  it("keeps the calendar end when the setting is off", () => {
    expect(plannedEndDate({ ...base, pauses, extendMonthCourses: false })).toBe("2027-03-31");
  });
  it("shifts a stored end date of an active enrolment the same way", () => {
    expect(plannedEndDate({ ...base, pauses, storedEndDate: "2027-03-20" })).toBe("2027-03-30");
  });
  it("leaves the end of a finished enrolment alone", () => {
    expect(plannedEndDate({ ...base, pauses, status: "finished", storedEndDate: "2027-02-14" })).toBe("2027-02-14");
  });
  it("has no planned end for a course sold by sessions", () => {
    expect(plannedEndDate({ ...base, billingUnit: "sessions", monthCount: null, pauses })).toBeNull();
  });
  it("has none without a month count and no stored date", () => {
    expect(plannedEndDate({ ...base, monthCount: null, pauses })).toBeNull();
  });
  it("shortening a pause moves the end back by itself", () => {
    expect(plannedEndDate({ ...base, pauses: [{ startsOn: "2027-02-01", endsOn: "2027-02-04" }] })).toBe("2027-04-04");
    expect(plannedEndDate({ ...base, pauses: [] })).toBe("2027-03-31");
  });
});

describe("pausesForMoneyRules", () => {
  const pauses = [{ startsOn: "2027-02-01", endsOn: "2027-02-10" }];
  it("passes pauses of sessions courses and of month courses with the setting on", () => {
    expect(pausesForMoneyRules("sessions", pauses, false)).toEqual(pauses);
    expect(pausesForMoneyRules("months", pauses, true)).toEqual(pauses);
  });
  it("passes none for a month course with the setting off", () => {
    expect(pausesForMoneyRules("months", pauses, false)).toEqual([]);
  });
});

describe("sessionsLeftOf", () => {
  it("counts attended and expired sessions as used and never goes below zero", () => {
    expect(sessionsLeftOf({ purchased: 24, attended: 10, expiredCredits: 1, returned: 0 })).toBe(13);
    expect(sessionsLeftOf({ purchased: 24, attended: 30, expiredCredits: 0, returned: 0 })).toBe(0);
    expect(sessionsLeftOf({ purchased: 24, attended: 10, expiredCredits: 0, returned: 4 })).toBe(10);
  });
});
