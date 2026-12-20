import { describe, expect, it } from "vitest";
import { COMPARE_FIGURES, DEFAULT_FIGURE, figureByKey, visibleFigures, type BranchFigures } from "./compare-figures";
import { zeroMoney } from "./money-model";
import { zeroFigures } from "./students-model";

const B = "b0000000-0000-4000-8000-00000000000b";
const empty = (): BranchFigures => ({ money: zeroMoney(), students: zeroFigures(), overdueVnd: 0 });

describe("COMPARE_FIGURES", () => {
  it("has unique keys, a direction and a label for every figure, and the default exists", () => {
    const keys = COMPARE_FIGURES.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of COMPARE_FIGURES) {
      expect(["higher", "lower"]).toContain(f.better);
      expect(f.labelKey).toBeTruthy();
      expect(f.resource).toBe("finance_reports");
    }
    expect(figureByKey(DEFAULT_FIGURE)).toBeDefined();
  });

  it("marks leavers, refunds, discounts, overdue and outstanding as lower-is-better (defaults row 384)", () => {
    const lower = COMPARE_FIGURES.filter((f) => f.better === "lower").map((f) => f.key).sort();
    expect(lower).toEqual(["discountVnd", "left", "outstandingVnd", "overdueVnd", "refundVnd"]);
  });

  it("has no commission, pay or margin figure", () => {
    for (const f of COMPARE_FIGURES) expect(f.key.toLowerCase()).not.toMatch(/commission|pay|margin/);
  });

  it("reads each figure from the right place and gives null for a rate without a denominator", () => {
    const f = empty();
    f.money.earnedVnd = 5_000_000;
    f.overdueVnd = 700;
    f.students.active = 4;
    f.students.earnedVnd = 5_000_000;
    f.students.ended = 0;
    f.students.leads = 10;
    f.students.enrolledLeads = 3;
    const v = (k: string) => figureByKey(k)!.value(f);
    expect(v("earnedVnd")).toBe(5_000_000);
    expect(v("overdueVnd")).toBe(700);
    expect(v("active")).toBe(4);
    expect(v("renewalRate")).toBeNull();
    expect(v("conversion")).toBe(30);
    expect(v("salesProgress")).toBeNull();
    expect(v("revenuePerActive")).toBe(1_250_000);
  });

  it("drill-downs are null for zero or missing values and open a list for a real one", () => {
    for (const f of COMPARE_FIGURES) expect(f.drill("2026-11", B, 0, empty())).toBeNull();
    const some = empty();
    some.students.enrolledLeads = 2;
    some.students.salesRevenueVnd = 10;
    expect(figureByKey("conversion")!.drill("2026-11", B, 20, some)).toContain("stage=enrolled");
    expect(figureByKey("salesProgress")!.drill("2026-11", B, 20, some)).toContain("/staff/commission/dashboard");
    expect(figureByKey("discountVnd")!.drill("2026-11", B, 100)).toBeNull();
    expect(figureByKey("earnedVnd")!.drill("2026-11", B, 100)).toContain("/staff/reports/earned-outstanding");
    expect(figureByKey("earnedVnd")!.drill("2026-11", B, 100)).toContain(B);
    expect(figureByKey("active")!.drill("2026-11", B, 3)).toContain("/staff/reports/students");
    expect(figureByKey("renewalRate")!.drill("2026-11", B, null)).toBeNull();
  });

  it("visibleFigures filters by resource", () => {
    expect(visibleFigures(() => true)).toHaveLength(COMPARE_FIGURES.length);
    expect(visibleFigures(() => false)).toHaveLength(0);
  });
});
