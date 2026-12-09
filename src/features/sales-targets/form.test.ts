import { describe, expect, it } from "vitest";
import { branchTotals, clearSchema, monthInWindow, parseFigure, progressPercent, setSchema, specificCode, targetPickerMonths } from "./form";

const B = "11111111-1111-4111-8111-111111111111";
const U = "22222222-2222-4222-8222-222222222222";
const base = { branchId: B, month: "2026-12", salesUserId: U, revenueTargetVnd: 1_000_000, enrolmentTarget: 5, version: null };

describe("setSchema", () => {
  it("accepts a month, integer figures and a null version", () => {
    const r = setSchema.safeParse(base);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.month).toBe("2026-12");
  });
  it("takes one figure alone, and a null person (the branch)", () => {
    expect(setSchema.safeParse({ ...base, enrolmentTarget: null, salesUserId: null }).success).toBe(true);
    expect(setSchema.safeParse({ ...base, revenueTargetVnd: null }).success).toBe(true);
  });
  it("needs at least one figure", () => {
    const r = setSchema.safeParse({ ...base, revenueTargetVnd: null, enrolmentTarget: null });
    expect(r.success).toBe(false);
    if (!r.success) expect(specificCode(r.error)).toBe("sales_target.figures_required");
  });
  it.each([-1, 1.5, 1_000_000_000_000])("refuses revenue %s", (v) => {
    const r = setSchema.safeParse({ ...base, revenueTargetVnd: v });
    expect(r.success).toBe(false);
    if (!r.success) expect(specificCode(r.error)).toBe("sales_target.figure_out_of_range");
  });
  it("refuses enrolments above 100 000 and keeps the maximum", () => {
    expect(setSchema.safeParse({ ...base, enrolmentTarget: 100_001 }).success).toBe(false);
    expect(setSchema.safeParse({ ...base, enrolmentTarget: 100_000, revenueTargetVnd: 999_999_999_999 }).success).toBe(true);
  });
  it.each(["2026-13", "2026-1", "2026-12-01", "", "abc"])("refuses month %j", (m) => {
    const r = setSchema.safeParse({ ...base, month: m });
    expect(r.success).toBe(false);
    if (!r.success) expect(specificCode(r.error)).toBe("sales_target.month_invalid");
  });
  it("is strict: unknown keys and string figures are plain validation errors", () => {
    expect(setSchema.safeParse({ ...base, updatedBy: U }).success).toBe(false);
    const r = setSchema.safeParse({ ...base, revenueTargetVnd: "1000" });
    expect(r.success).toBe(false);
    if (!r.success) expect(specificCode(r.error)).toBeNull();
  });
});

describe("clearSchema", () => {
  it("needs a version", () => {
    expect(clearSchema.safeParse({ branchId: B, month: "2026-12", salesUserId: null, version: 2 }).success).toBe(true);
    expect(clearSchema.safeParse({ branchId: B, month: "2026-12", salesUserId: null, version: null }).success).toBe(false);
  });
});

describe("monthInWindow", () => {
  it("allows 2020-01 to 24 months ahead, past months included", () => {
    expect(monthInWindow("2020-01", "2026-12")).toBe(true);
    expect(monthInWindow("2019-12", "2026-12")).toBe(false);
    expect(monthInWindow("2028-12", "2026-12")).toBe(true);
    expect(monthInWindow("2029-01", "2026-12")).toBe(false);
  });
});

describe("branchTotals (defaults row 67)", () => {
  const none = { revenueTargetVnd: null, enrolmentTarget: null };
  it("is empty when nothing is set", () => {
    expect(branchTotals(none, [none, none])).toEqual({ derived: none, effective: none });
  });
  it("sums the people figure by figure; a missing figure stays null", () => {
    const r = branchTotals(none, [
      { revenueTargetVnd: 100, enrolmentTarget: null },
      { revenueTargetVnd: 50, enrolmentTarget: null },
      none,
    ]);
    expect(r.derived).toEqual({ revenueTargetVnd: 150, enrolmentTarget: null });
    expect(r.effective).toEqual(r.derived);
  });
  it("lets the branch's own figure override per figure", () => {
    const r = branchTotals({ revenueTargetVnd: 1000, enrolmentTarget: null }, [{ revenueTargetVnd: 100, enrolmentTarget: 3 }]);
    expect(r.derived).toEqual({ revenueTargetVnd: 100, enrolmentTarget: 3 });
    expect(r.effective).toEqual({ revenueTargetVnd: 1000, enrolmentTarget: 3 });
  });
  it("a branch figure of 0 is a set figure", () => {
    expect(branchTotals({ revenueTargetVnd: 0, enrolmentTarget: null }, [{ revenueTargetVnd: 100, enrolmentTarget: null }]).effective.revenueTargetVnd).toBe(0);
  });
  it("refuses a sum beyond a safe integer", () => {
    const big = { revenueTargetVnd: Number.MAX_SAFE_INTEGER, enrolmentTarget: null };
    expect(() => branchTotals(none, [big, big])).toThrow();
  });
});

describe("progressPercent and parseFigure", () => {
  it("rounds down, may pass 100, and is null without a target", () => {
    expect(progressPercent(50, 200)).toBe(25);
    expect(progressPercent(299, 100)).toBe(299);
    expect(progressPercent(1, 3)).toBe(33);
    expect(progressPercent(10, 0)).toBeNull();
    expect(progressPercent(10, null)).toBeNull();
    expect(progressPercent(null, 10)).toBeNull();
  });
  it("reads grouped integers, empty as not set, and refuses the rest", () => {
    expect(parseFigure("1.500.000", 999_999_999_999)).toBe(1_500_000);
    expect(parseFigure(" 42 ", 100)).toBe(42);
    expect(parseFigure("", 100)).toBeNull();
    expect(parseFigure("1,5", 100)).toBeUndefined();
    expect(parseFigure("-3", 100)).toBeUndefined();
    expect(parseFigure("abc", 100)).toBeUndefined();
    expect(parseFigure("101", 100)).toBeUndefined();
  });
});

describe("targetPickerMonths", () => {
  it("offers 3 months ahead and 12 back, plus an older chosen month", () => {
    const list = targetPickerMonths("2026-12", "2026-12");
    expect(list[0]).toBe("2027-03");
    expect(list).toContain("2026-01");
    expect(list).not.toContain("2025-11");
    expect(targetPickerMonths("2026-12", "2024-05")[0]).toBe("2027-03");
    expect(targetPickerMonths("2026-12", "2024-05")).toContain("2024-05");
  });
});
