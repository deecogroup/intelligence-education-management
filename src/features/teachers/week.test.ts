import { describe, expect, it } from "vitest";
import { dayBounds, MAX_WEEKS_AWAY, parseDate, timetableWeek } from "./week";

const VN = "Asia/Ho_Chi_Minh";
// Tuesday 8 December 2026, 10:00 in Vietnam.
const NOW = new Date("2026-12-08T03:00:00Z");

describe("timetableWeek (issue #40 AC2)", () => {
  it("starts on Monday of the current week in the center's time zone", () => {
    const w = timetableWeek(undefined, VN, NOW);
    expect(w.start).toBe("2026-12-07");
    expect(w.end).toBe("2026-12-13");
    expect(w.days).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(w.today).toBe("2026-12-08");
    expect(w.isCurrent).toBe(true);
    // Local midnight Monday to local midnight next Monday, in UTC.
    expect(w.from.toISOString()).toBe("2026-12-06T17:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-12-13T17:00:00.000Z");
  });

  it("uses the local date, not UTC: Sunday 23:30 UTC is already Monday in Vietnam", () => {
    const w = timetableWeek(undefined, VN, new Date("2026-12-13T17:30:00Z"));
    expect(w.today).toBe("2026-12-14");
    expect(w.start).toBe("2026-12-14");
    // In UTC it is still Sunday 13th: that week starts on the 7th.
    expect(timetableWeek(undefined, "UTC", new Date("2026-12-13T17:30:00Z")).start).toBe("2026-12-07");
  });

  it("Sunday belongs to the week that started the Monday before", () => {
    expect(timetableWeek(undefined, VN, new Date("2026-12-13T10:00:00Z")).start).toBe("2026-12-07");
  });

  it("navigates with ?week= (any day of the week), previous and next", () => {
    const w = timetableWeek("2026-11-19", VN, NOW);
    expect(w.start).toBe("2026-11-16");
    expect(w.end).toBe("2026-11-22");
    expect(w.previous).toBe("2026-11-09");
    expect(w.next).toBe("2026-11-23");
    expect(w.isCurrent).toBe(false);
    const cur = timetableWeek(undefined, VN, NOW);
    expect(timetableWeek(cur.next, VN, NOW).previous).toBe(cur.start);
    expect(timetableWeek(cur.previous, VN, NOW).next).toBe(cur.start);
    // Across a year boundary.
    expect(timetableWeek("2027-01-01", VN, NOW).start).toBe("2026-12-28");
    expect(timetableWeek("2027-01-01", VN, NOW).next).toBe("2027-01-04");
  });

  it("falls back to the current week for an invalid or far-away date", () => {
    for (const bad of ["", "abc", "2026-02-30", "2026-13-01", "20261208", null, 42]) {
      expect(timetableWeek(bad, VN, NOW).start).toBe("2026-12-07");
    }
    expect(timetableWeek("2040-01-01", VN, NOW).start).toBe("2026-12-07");
    // A repeated query parameter: the first value.
    expect(timetableWeek(["2026-11-19", "2027-01-01"], VN, NOW).start).toBe("2026-11-16");
  });

  it("stops the navigation MAX_WEEKS_AWAY weeks from today", () => {
    let w = timetableWeek(undefined, VN, NOW);
    for (let i = 0; i < MAX_WEEKS_AWAY; i++) w = timetableWeek(w.next, VN, NOW);
    expect(w.next).toBeNull();
    expect(w.previous).not.toBeNull();
  });
});

describe("parseDate and dayBounds", () => {
  it("accepts real calendar dates only", () => {
    expect(parseDate("2028-02-29")).toBe("2028-02-29");
    expect(parseDate("2027-02-29")).toBeNull();
  });

  it("gives the UTC bounds of a local day", () => {
    const b = dayBounds("2026-12-08", VN);
    expect(b.from.toISOString()).toBe("2026-12-07T17:00:00.000Z");
    expect(b.to.toISOString()).toBe("2026-12-08T17:00:00.000Z");
  });
});
