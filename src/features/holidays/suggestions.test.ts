import { describe, expect, it } from "vitest";
import { isCovered, publicHolidaySuggestions } from "./suggestions";

describe("suggested public holidays", () => {
  it("lists the fixed solar dates of the year in calendar order; the adjacent National Day options start unticked", () => {
    const list = publicHolidaySuggestions(2027);
    expect(list.map((s) => [s.key, s.startDate, s.endDate, s.preselected])).toEqual([
      ["new_year", "2027-01-01", "2027-01-01", true],
      ["reunification", "2027-04-30", "2027-04-30", true],
      ["labour_day", "2027-05-01", "2027-05-01", true],
      ["national_day_before", "2027-09-01", "2027-09-01", false],
      ["national_day", "2027-09-02", "2027-09-02", true],
      ["national_day_after", "2027-09-03", "2027-09-03", false],
    ]);
  });

  it("never computes lunar holidays (Tết, Hùng Kings)", () => {
    for (const s of publicHolidaySuggestions(2026)) {
      expect(["01-01", "04-30", "05-01", "09-01", "09-02", "09-03"]).toContain(s.startDate.slice(5));
    }
  });

  it("refuses a year outside the supported range", () => {
    expect(() => publicHolidaySuggestions(1999)).toThrow(RangeError);
    expect(() => publicHolidaySuggestions(2026.5)).toThrow(RangeError);
  });

  it("treats a suggestion as a duplicate only when a center-wide closure covers all of it", () => {
    const day = { startDate: "2026-09-02", endDate: "2026-09-02" };
    expect(isCovered(day, [{ branchId: null, startDate: "2026-09-01", endDate: "2026-09-03" }])).toBe(true);
    expect(isCovered(day, [{ branchId: null, startDate: "2026-09-02", endDate: "2026-09-02" }])).toBe(true);
    // A branch closure on the same day is not the center's holiday.
    expect(isCovered(day, [{ branchId: "00000000-0000-4000-8000-000000000001", startDate: "2026-09-02", endDate: "2026-09-02" }])).toBe(false);
    expect(isCovered(day, [{ branchId: null, startDate: "2026-09-03", endDate: "2026-09-04" }])).toBe(false);
  });
});
