import { describe, expect, it } from "vitest";
import { cover, daysBetween, nextDay, overlapsOrTouches, recordAbsenceSchema } from "./schema";

const ID = "00000000-0000-4000-8000-000000000001";

describe("recordAbsenceSchema", () => {
  it("defaults the end to the start (one day) and tidies the reason", () => {
    const r = recordAbsenceSchema.parse({ studentId: ID, fromDate: "2027-01-04", reason: "  Ốm   sốt " });
    expect(r).toEqual({ studentId: ID, fromDate: "2027-01-04", toDate: "2027-01-04", reason: "Ốm sốt" });
    expect(recordAbsenceSchema.parse({ studentId: ID, fromDate: "2027-01-04", toDate: "", reason: "x" }).toDate).toBe("2027-01-04");
  });

  it("keeps a given end date", () => {
    expect(recordAbsenceSchema.parse({ studentId: ID, fromDate: "2027-01-04", toDate: "2027-01-08", reason: "x" }).toDate).toBe("2027-01-08");
  });

  it("requires a start date and a reason, and refuses bad dates, long reasons and extra keys", () => {
    const issues = (v: Record<string, unknown>) => recordAbsenceSchema.safeParse(v).error?.issues.map((i) => [i.path.join("."), i.message]);
    expect(issues({ studentId: ID, fromDate: "", reason: "x" })).toEqual([["fromDate", "validation.required"]]);
    expect(issues({ studentId: ID, fromDate: "2027-02-30", reason: "x" })).toEqual([["fromDate", "students.invalid_date"]]);
    expect(issues({ studentId: ID, fromDate: "2027-01-04", reason: "   " })).toEqual([["reason", "validation.required"]]);
    expect(issues({ studentId: ID, fromDate: "2027-01-04", reason: "a".repeat(501) })).toEqual([["reason", "validation.too_long"]]);
    expect(recordAbsenceSchema.safeParse({ studentId: ID, fromDate: "2027-01-04", reason: "x", status: "needs_review" }).success).toBe(false);
  });
});

describe("date helpers", () => {
  it("counts days and steps over month and year ends", () => {
    expect(daysBetween("2027-01-30", "2027-03-02")).toBe(31);
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2028-02-28")).toBe("2028-02-29");
  });

  it("treats overlapping and touching ranges as one, and a one-day gap as separate", () => {
    const a = { fromDate: "2027-01-04", toDate: "2027-01-06" };
    expect(overlapsOrTouches(a, { fromDate: "2027-01-06", toDate: "2027-01-08" })).toBe(true);
    expect(overlapsOrTouches(a, { fromDate: "2027-01-07", toDate: "2027-01-08" })).toBe(true);
    expect(overlapsOrTouches(a, { fromDate: "2027-01-01", toDate: "2027-01-03" })).toBe(true);
    expect(overlapsOrTouches(a, { fromDate: "2027-01-08", toDate: "2027-01-09" })).toBe(false);
    expect(overlapsOrTouches(a, { fromDate: "2027-01-01", toDate: "2027-01-02" })).toBe(false);
  });

  it("covers a set of ranges", () => {
    expect(cover([{ fromDate: "2027-01-04", toDate: "2027-01-06" }, { fromDate: "2027-01-02", toDate: "2027-01-03" }, { fromDate: "2027-01-05", toDate: "2027-01-09" }])).toEqual({
      fromDate: "2027-01-02",
      toDate: "2027-01-09",
    });
  });
});
