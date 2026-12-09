import { describe, expect, it } from "vitest";
import { addDays, calculatePeriodSchema, createPeriodSchema, daysBetween, endOfMonth, parsePeriodDraft, periodDatesValid, proposePeriod, setPeriodStatusSchema, startOfMonth } from "./form";

const U = "00000000-0000-4000-8000-000000000001";

describe("period dates", () => {
  it("works out month ends and day steps", () => {
    expect(endOfMonth("2026-02-10")).toBe("2026-02-28");
    expect(endOfMonth("2028-02-10")).toBe("2028-02-29");
    expect(endOfMonth("2026-12-31")).toBe("2026-12-31");
    expect(startOfMonth("2026-12-09")).toBe("2026-12-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetween("2026-11-01", "2026-11-30")).toBe(29);
  });

  it("proposes the calendar month after the latest period (row 13), or this month with none", () => {
    expect(proposePeriod("2026-11-30", "2026-12-09")).toEqual({ startsOn: "2026-12-01", endsOn: "2026-12-31" });
    expect(proposePeriod("2026-12-31", "2026-12-09")).toEqual({ startsOn: "2027-01-01", endsOn: "2027-01-31" });
    expect(proposePeriod("2026-11-15", "2026-12-09")).toEqual({ startsOn: "2026-11-16", endsOn: "2026-11-30" });
    expect(proposePeriod(null, "2026-12-09")).toEqual({ startsOn: "2026-12-01", endsOn: "2026-12-31" });
  });

  it("accepts an end on or after the start and under a year", () => {
    expect(periodDatesValid("2026-11-01", "2026-11-01")).toBe(true);
    expect(periodDatesValid("2026-11-02", "2026-11-01")).toBe(false);
    expect(periodDatesValid("2027-01-01", "2028-01-01")).toBe(true);
    expect(periodDatesValid("2027-01-01", "2028-01-02")).toBe(false);
    expect(periodDatesValid("2027-02-30", "2027-03-01")).toBe(false);
  });

  it("parses the form draft with field errors", () => {
    expect(parsePeriodDraft({ startsOn: "2026-11-01", endsOn: "2026-11-30" })).toEqual({ ok: true, period: { startsOn: "2026-11-01", endsOn: "2026-11-30" } });
    expect(parsePeriodDraft({ startsOn: "", endsOn: "2026-11-30" })).toEqual({ ok: false, errors: { startsOn: "validation.required" } });
    expect(parsePeriodDraft({ startsOn: "2026-11-30", endsOn: "2026-11-01" })).toEqual({ ok: false, errors: { endsOn: "payroll.period_dates_invalid" } });
    expect(parsePeriodDraft({ startsOn: "x", endsOn: "y" })).toEqual({ ok: false, errors: { startsOn: "validation.invalid", endsOn: "validation.invalid" } });
  });
});

describe("schemas", () => {
  it("createPeriodSchema reports the dates message on the end field", () => {
    expect(createPeriodSchema.safeParse({ startsOn: "2026-11-01", endsOn: "2026-11-30" }).success).toBe(true);
    const bad = createPeriodSchema.safeParse({ startsOn: "2026-11-30", endsOn: "2026-11-01" });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]).toMatchObject({ path: ["endsOn"], message: "payroll.period_dates_invalid" });
    expect(createPeriodSchema.safeParse({ startsOn: "2026-11-01", endsOn: "2026-11-30", x: 1 }).success).toBe(false);
  });

  it("status changes are open or in_review only (approval is #143)", () => {
    expect(setPeriodStatusSchema.safeParse({ periodId: U, version: 1, status: "in_review" }).success).toBe(true);
    expect(setPeriodStatusSchema.safeParse({ periodId: U, version: 1, status: "approved" }).success).toBe(false);
  });

  it("calculatePeriodSchema takes an optional teacher", () => {
    expect(calculatePeriodSchema.safeParse({ periodId: U }).success).toBe(true);
    expect(calculatePeriodSchema.safeParse({ periodId: U, teacherId: U }).success).toBe(true);
    expect(calculatePeriodSchema.safeParse({ periodId: U, teacherId: "x" }).success).toBe(false);
  });
});
