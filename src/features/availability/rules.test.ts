import { describe, expect, it } from "vitest";
import { datesIntersect, effectiveRows, otherBranchClashes, rangeConflict, rowsToDays, toRows, validateWeek } from "./rules";
import type { AvailabilityDay, ElsewhereRow } from "./types";

const avail = (weekday: AvailabilityDay["weekday"], ...ranges: [string, string][]): AvailabilityDay => ({
  weekday,
  kind: "available",
  ranges: ranges.map(([start, end]) => ({ start, end })),
});

describe("validateWeek", () => {
  it("accepts an empty week, ranges back to back and a day off", () => {
    expect(validateWeek([])).toBeNull();
    expect(validateWeek([avail(1, ["08:00", "12:00"], ["12:00", "17:00"]), { weekday: 7, kind: "day_off" }])).toBeNull();
  });

  it("refuses overlapping ranges of one weekday, with the field of the day", () => {
    expect(validateWeek([avail(2, ["08:00", "12:00"]), avail(3, ["13:00", "15:00"], ["14:59", "16:00"])])).toEqual({
      field: "days.1.ranges",
      code: "availability.ranges_overlap",
    });
    // Order of the ranges does not matter.
    expect(validateWeek([avail(2, ["10:00", "12:00"], ["08:00", "10:01"])])?.code).toBe("availability.ranges_overlap");
  });

  it("refuses a weekday that is both a day off and available", () => {
    expect(validateWeek([avail(4, ["08:00", "09:00"]), { weekday: 4, kind: "day_off" }])).toEqual({ field: "days.1", code: "availability.day_conflict" });
    expect(validateWeek([{ weekday: 4, kind: "day_off" }, avail(4, ["08:00", "09:00"])])?.code).toBe("availability.day_conflict");
  });

  it("refuses a weekday twice, bad times, an empty day and too many ranges", () => {
    expect(validateWeek([avail(1, ["08:00", "09:00"]), avail(1, ["10:00", "11:00"])])?.code).toBe("validation.invalid");
    expect(validateWeek([avail(1, ["09:00", "09:00"])])?.code).toBe("validation.invalid");
    expect(validateWeek([avail(1, ["10:00", "09:00"])])?.code).toBe("validation.invalid");
    expect(validateWeek([avail(1, ["8:00", "9:00"])])?.code).toBe("validation.invalid");
    expect(validateWeek([avail(1, ["08:00", "24:00"])])?.code).toBe("validation.invalid");
    expect(validateWeek([avail(1)])?.code).toBe("validation.invalid");
    const seven = Array.from({ length: 7 }, (_, i): [string, string] => [`0${i + 1}:00`, `0${i + 1}:30`]);
    expect(validateWeek([avail(1, ...seven)])?.code).toBe("validation.invalid");
    expect(validateWeek([avail(1, ...seven.slice(0, 6))])).toBeNull();
  });
});

describe("rangeConflict (travel buffer 30)", () => {
  const a = { start: "08:00", end: "10:00" };
  it("an overlap clashes, with no travel flag", () => {
    expect(rangeConflict(a, { start: "09:59", end: "12:00" }, 30)).toEqual({ travel: false });
    expect(rangeConflict(a, { start: "07:00", end: "08:01" }, 30)).toEqual({ travel: false });
  });
  it("a gap shorter than the buffer clashes, exactly the buffer is allowed", () => {
    expect(rangeConflict(a, { start: "10:29", end: "12:00" }, 30)).toEqual({ travel: true });
    expect(rangeConflict(a, { start: "10:30", end: "12:00" }, 30)).toBeNull();
    expect(rangeConflict(a, { start: "10:31", end: "12:00" }, 30)).toBeNull();
    expect(rangeConflict(a, { start: "06:00", end: "07:31" }, 30)).toEqual({ travel: true });
    expect(rangeConflict(a, { start: "06:00", end: "07:30" }, 30)).toBeNull();
  });
  it("back to back at buffer 0 is allowed, an overlap still clashes", () => {
    expect(rangeConflict(a, { start: "10:00", end: "11:00" }, 0)).toBeNull();
    expect(rangeConflict(a, { start: "09:00", end: "11:00" }, 0)).toEqual({ travel: false });
  });
});

describe("datesIntersect", () => {
  it("compares closed windows, open at the end when null", () => {
    expect(datesIntersect("2026-12-10", null, "2026-01-01", null)).toBe(true);
    expect(datesIntersect("2026-12-10", null, "2026-01-01", "2026-12-09")).toBe(false);
    expect(datesIntersect("2026-12-10", null, "2026-01-01", "2026-12-10")).toBe(true);
    expect(datesIntersect("2026-12-10", null, "2027-01-01", null)).toBe(true);
    expect(datesIntersect("2026-12-10", "2026-12-20", "2026-12-21", null)).toBe(false);
  });
});

describe("otherBranchClashes", () => {
  const e = (over: Partial<ElsewhereRow> = {}): ElsewhereRow => ({
    branchId: null,
    weekday: 2,
    startTime: "08:00:00",
    endTime: "12:00:00",
    validFrom: "2026-11-01",
    validTo: null,
    ...over,
  });
  it("finds overlaps and short gaps on the same weekday only", () => {
    const days = [avail(2, ["11:00", "13:00"], ["15:00", "16:00"]), avail(3, ["08:00", "12:00"])];
    const got = otherBranchClashes(days, "2026-12-15", [e()], 30);
    expect(got.map((c) => [c.weekday, c.start, c.end, c.travel])).toEqual([
      [2, "11:00", "13:00", false],
    ]);
    expect(got[0].other).toEqual({ branchId: null, start: "08:00", end: "12:00", validFrom: "2026-11-01", validTo: null });
  });
  it("allows exactly the buffer, flags a shorter gap as travel", () => {
    expect(otherBranchClashes([avail(2, ["12:30", "14:00"])], "2026-12-15", [e()], 30)).toEqual([]);
    expect(otherBranchClashes([avail(2, ["12:29", "14:00"])], "2026-12-15", [e()], 30)[0].travel).toBe(true);
  });
  it("ignores ranges whose validity ended before the new week starts, and days off", () => {
    expect(otherBranchClashes([avail(2, ["09:00", "10:00"])], "2026-12-15", [e({ validTo: "2026-12-14" })], 30)).toEqual([]);
    expect(otherBranchClashes([avail(2, ["09:00", "10:00"])], "2026-12-15", [e({ validTo: "2026-12-15" })], 30)).toHaveLength(1);
    expect(otherBranchClashes([{ weekday: 2, kind: "day_off" }], "2026-12-15", [e()], 30)).toEqual([]);
  });
});

describe("toRows and rowsToDays", () => {
  it("round-trips a week", () => {
    const days: AvailabilityDay[] = [avail(1, ["08:00", "10:00"], ["14:00", "16:00"]), { weekday: 6, kind: "day_off" }];
    expect(toRows(days)).toEqual([
      { weekday: 1, kind: "available", startTime: "08:00", endTime: "10:00" },
      { weekday: 1, kind: "available", startTime: "14:00", endTime: "16:00" },
      { weekday: 6, kind: "day_off", startTime: null, endTime: null },
    ]);
    expect(rowsToDays(toRows(days).map((r) => ({ ...r, startTime: r.startTime && `${r.startTime}:00`, endTime: r.endTime && `${r.endTime}:00` })))).toEqual(days);
  });
});

describe("effectiveRows", () => {
  const row = (validFrom: string, validTo: string | null, weekday = 1) => ({ weekday, kind: "available" as const, startTime: "08:00", endTime: "10:00", validFrom, validTo });
  it("ends earlier rows the day before, replaces later ones and adds the new week", () => {
    const got = effectiveRows([row("2026-01-01", null), row("2026-02-01", "2026-03-01"), row("2026-12-20", null), row("2026-12-15", null)], "2026-12-15", "2026-12-14", [
      avail(3, ["09:00", "11:00"]),
    ]);
    expect(got.map((r) => [r.weekday, r.validFrom, r.validTo])).toEqual([
      [1, "2026-01-01", "2026-12-14"],
      [1, "2026-02-01", "2026-03-01"],
      [3, "2026-12-15", null],
    ]);
  });
  it("an empty week clears the hours from the day", () => {
    expect(effectiveRows([row("2026-01-01", null)], "2026-12-15", "2026-12-14", []).map((r) => r.validTo)).toEqual(["2026-12-14"]);
  });
});
