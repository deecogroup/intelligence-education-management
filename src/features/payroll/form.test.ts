import { describe, expect, it } from "vitest";
import { addAdjustmentSchema, addDays, adjustmentKindOf, approveStatementsSchema, calculatePeriodSchema, parseAdjustmentDraft, payrollFileName, removeAdjustmentSchema, createPeriodSchema, daysBetween, endOfMonth, parsePeriodDraft, periodDatesValid, proposePeriod, setPeriodStatusSchema, startOfMonth } from "./form";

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

  it("status changes are open, in_review or approved (#143), nothing else", () => {
    expect(setPeriodStatusSchema.safeParse({ periodId: U, version: 1, status: "in_review" }).success).toBe(true);
    expect(setPeriodStatusSchema.safeParse({ periodId: U, version: 1, status: "approved" }).success).toBe(true);
    expect(setPeriodStatusSchema.safeParse({ periodId: U, version: 1, status: "locked" }).success).toBe(false);
  });

  it("calculatePeriodSchema takes an optional teacher", () => {
    expect(calculatePeriodSchema.safeParse({ periodId: U }).success).toBe(true);
    expect(calculatePeriodSchema.safeParse({ periodId: U, teacherId: U }).success).toBe(true);
    expect(calculatePeriodSchema.safeParse({ periodId: U, teacherId: "x" }).success).toBe(false);
  });
});

describe("adjustments (#143, defaults row 64)", () => {
  const base = { periodId: U, teacherId: U, branchId: U, statementVersion: 3, kind: "bonus" as const, amountVnd: 500_000, note: "  Thưởng chuyên cần  " };

  it("takes a positive whole amount and a trimmed note, a version or null", () => {
    const ok = addAdjustmentSchema.safeParse(base);
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.note).toBe("Thưởng chuyên cần");
    expect(addAdjustmentSchema.safeParse({ ...base, statementVersion: null }).success).toBe(true);
    expect(addAdjustmentSchema.safeParse({ ...base, amountVnd: 999_999_999_999 }).success).toBe(true);
  });

  it("takes the id of the line it corrects, or none (#317)", () => {
    for (const correctsLineId of [U, null, undefined]) expect(addAdjustmentSchema.safeParse({ ...base, correctsLineId }).success, String(correctsLineId)).toBe(true);
    expect(addAdjustmentSchema.safeParse({ ...base, correctsLineId: "x" }).success).toBe(false);
  });

  it("refuses a missing note, a zero, negative, fractional or huge amount, an unknown kind and extra keys", () => {
    for (const bad of [{ note: "   " }, { note: "" }, { note: "x".repeat(1001) }, { amountVnd: 0 }, { amountVnd: -5 }, { amountVnd: 1.5 }, { amountVnd: 1_000_000_000_000 }, { kind: "fine" }, { extra: 1 }]) {
      expect(addAdjustmentSchema.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("reports the note and amount on their own fields in the form", () => {
    expect(parseAdjustmentDraft({ kind: "deduction", amount: "1.200.000", note: " đi muộn ", branchId: "b" })).toEqual({
      ok: true,
      adjustment: { kind: "deduction", amountVnd: 1_200_000, note: "đi muộn", branchId: "b" },
    });
    expect(parseAdjustmentDraft({ kind: "bonus", amount: "", note: "", branchId: "" })).toEqual({
      ok: false,
      errors: { amount: "validation.required", note: "validation.required", branchId: "validation.required" },
    });
    expect(parseAdjustmentDraft({ kind: "bonus", amount: "0", note: "x", branchId: "b" })).toEqual({ ok: false, errors: { amount: "validation.invalid" } });
    expect(parseAdjustmentDraft({ kind: "bonus", amount: "12,5", note: "x", branchId: "b" })).toEqual({ ok: false, errors: { amount: "validation.invalid" } });
  });

  it("tells a deduction from a bonus by the sign", () => {
    expect(adjustmentKindOf(-1)).toBe("deduction");
    expect(adjustmentKindOf(1)).toBe("bonus");
    expect(adjustmentKindOf(null)).toBe("bonus");
  });

  it("validates removal, approval and the file names (days only, never a name)", () => {
    expect(removeAdjustmentSchema.safeParse({ lineId: U, statementVersion: 2 }).success).toBe(true);
    expect(removeAdjustmentSchema.safeParse({ lineId: "x", statementVersion: 2 }).success).toBe(false);
    expect(approveStatementsSchema.safeParse({ parts: [{ statementId: U, version: 1 }] }).success).toBe(true);
    expect(approveStatementsSchema.safeParse({ parts: [] }).success).toBe(false);
    expect(approveStatementsSchema.safeParse({ parts: [{ statementId: U }] }).success).toBe(false);
    expect(payrollFileName("phieu-luong", "2026-11-01", "2026-11-30", "pdf")).toBe("phieu-luong-2026-11-01_2026-11-30.pdf");
    expect(payrollFileName("bang-luong", "2026-11-01", "2026-11-30", "xlsx")).toBe("bang-luong-2026-11-01_2026-11-30.xlsx");
  });
});
