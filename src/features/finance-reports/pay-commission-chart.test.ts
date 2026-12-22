import { describe, expect, it } from "vitest";
import { branchGroups, changeText, compactVnd, monthlyGroups, periodChange, previousMonthRange, hasProvisional, panelShare, rankBranches, sharePercent, trendSections } from "./pay-commission-chart";
import { commissionCell, emptyCommissionCell, emptyPayCell, payCell } from "./pay-commission-model";
import { COMMISSION_SERIES, PAY_SERIES } from "./series";

const pay = (approvedVnd: number, draftVnd: number, branchId: string, month: string) => ({ branchId, month, ...payCell({ ...emptyPayCell(), approvedVnd, draftVnd, draftStatementCount: draftVnd > 0 ? 1 : 0 }) });

describe("pay chart data", () => {
  const rows = [pay(100, 0, "b1", "2026-01"), pay(0, 50, "b2", "2026-01"), pay(70, 30, "b1", "2026-02")];
  const byMonth = { "2026-01": payCell({ ...emptyPayCell(), approvedVnd: 100, draftVnd: 50 }), "2026-02": payCell({ ...emptyPayCell(), approvedVnd: 70, draftVnd: 30 }) };
  const section = { rows, byMonth };

  it("keeps approved and draft apart per month, zeros for a missing month", () => {
    expect(monthlyGroups(["2026-01", "2026-02", "2026-03"], section, PAY_SERIES)).toEqual([
      { key: "2026-01", values: { "pay-approved": 100, "pay-draft": 50 } },
      { key: "2026-02", values: { "pay-approved": 70, "pay-draft": 30 } },
      { key: "2026-03", values: { "pay-approved": 0, "pay-draft": 0 } },
    ]);
  });

  it("sums the range per branch, only for the branches given, without mixing series", () => {
    expect(branchGroups([{ id: "b1" }, { id: "b2" }], section, PAY_SERIES)).toEqual([
      { key: "b1", values: { "pay-approved": 170, "pay-draft": 30 } },
      { key: "b2", values: { "pay-approved": 0, "pay-draft": 50 } },
    ]);
    expect(branchGroups([{ id: "b1" }], section, PAY_SERIES)).toEqual([{ key: "b1", values: { "pay-approved": 170, "pay-draft": 30 } }]);
  });
});

describe("commission chart data", () => {
  it("has approved, draft and not-yet-filed as three separate series", () => {
    const c = commissionCell({ ...emptyCommissionCell(), approvedVnd: 10, approvedStatementCount: 1, draftVnd: 4, draftStatementCount: 1, unfiledVnd: 6, unfiledLineCount: 2 });
    const section = { rows: [{ branchId: "b1", month: "m", ...c }], byMonth: { m: c } };
    expect(monthlyGroups(["m"], section, COMMISSION_SERIES)).toEqual([{ key: "m", values: { "commission-approved": 10, "commission-draft": 4, "commission-unfiled": 6 } }]);
    expect(branchGroups([{ id: "b1" }], section, COMMISSION_SERIES)[0].values).toEqual({ "commission-approved": 10, "commission-draft": 4, "commission-unfiled": 6 });
  });
});

describe("previous period", () => {
  it("is the same number of months just before the range", () => {
    expect(previousMonthRange("2026-04", "2026-06")).toEqual({ from: "2026-01", to: "2026-03" });
    expect(previousMonthRange("2026-02", "2026-02")).toEqual({ from: "2026-01", to: "2026-01" });
    expect(previousMonthRange("2026-01", "2026-06")).toEqual({ from: "2025-07", to: "2025-12" });
  });
  it("computes the change and the rounded percentage; none against zero", () => {
    expect(periodChange(112, 100)).toEqual({ current: 112, previous: 100, change: 12, percent: 12 });
    expect(periodChange(50, 200)).toMatchObject({ change: -150, percent: -75 });
    expect(periodChange(5, 0)).toMatchObject({ change: 5, percent: null });
  });
  it("words: up, down, none, and Kỳ trước: 0 whenever the previous period is zero", () => {
    expect(changeText(periodChange(112, 100))).toEqual({ kind: "up", change: 12, percent: 12 });
    expect(changeText(periodChange(50, 200))).toEqual({ kind: "down", change: 150, percent: 75 });
    expect(changeText(periodChange(100, 100)).kind).toBe("none");
    expect(changeText(periodChange(5, 0)).kind).toBe("previousZero");
    expect(changeText(periodChange(0, 0)).kind).toBe("previousZero");
  });
});

describe("compactVnd", () => {
  it("compacts amounts", () => {
    expect(compactVnd(0)).toEqual({ unit: "unit", value: 0 });
    expect(compactVnd(850)).toEqual({ unit: "unit", value: 850 });
    expect(compactVnd(400000)).toEqual({ unit: "thousand", value: 400 });
    expect(compactVnd(12_500_000)).toEqual({ unit: "million", value: 12.5 });
    expect(compactVnd(2_500_000_000)).toEqual({ unit: "billion", value: 2.5 });
  });
});

describe("trend sections (similar magnitude)", () => {
  it("draws both approved measures when one is at least a fifth of the other", () => {
    expect(trendSections(1_000_000, 200_000)).toEqual(["pay", "commission"]);
    expect(trendSections(300_000, 1_000_000)).toEqual(["pay", "commission"]);
    expect(trendSections(0, 0)).toEqual(["pay", "commission"]);
  });
  it("keeps only the larger one when the other is under a fifth of it (the smaller is tile-only)", () => {
    expect(trendSections(1_000_000, 199_999)).toEqual(["pay"]);
    expect(trendSections(100_000, 1_000_000)).toEqual(["commission"]);
    expect(trendSections(0, 5)).toEqual(["commission"]);
  });
  it("without commission (HR) only pay", () => {
    expect(trendSections(0, null)).toEqual(["pay"]);
    expect(trendSections(5, null)).toEqual(["pay"]);
  });
});

describe("branch ranking", () => {
  const branches = [
    { id: "a", name: "Chi nhánh A" },
    { id: "b", name: "Chi nhánh B" },
    { id: "c", name: "Chi nhánh C" },
  ];
  it("orders by value, largest first, ties by name, and sums the rest after the limit", () => {
    const r = rankBranches(branches, new Map([["a", 10], ["b", 30], ["c", 10]]), 2);
    expect(r.top.map((b) => b.id)).toEqual(["b", "a"]);
    expect(r.rest).toEqual({ count: 1, value: 10 });
    expect(r.total).toBe(50);
  });
  it("a branch without a value is 0 and there is no rest within the limit", () => {
    const r = rankBranches(branches, new Map([["a", 5]]), 6);
    expect(r.top.map((b) => [b.id, b.value])).toEqual([["a", 5], ["b", 0], ["c", 0]]);
    expect(r.rest).toBeNull();
  });
  it("share is a whole percent of the same total, null for a total of 0", () => {
    expect(sharePercent(1, 3)).toBe(33);
    expect(sharePercent(0, 0)).toBeNull();
  });
});

describe("negative amounts in branch panels (#525)", () => {
  it("hides shares when any value is negative, shows them otherwise", () => {
    expect(panelShare(60, 100, false)).toBe(60);
    expect(panelShare(150, 100, true)).toBeNull();
    expect(panelShare(-50, 100, true)).toBeNull();
    expect(panelShare(0, 0, false)).toBeNull();
  });
  it("rankBranches flags a negative branch", () => {
    const names = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    expect(rankBranches(names, new Map([["a", 150], ["b", -50]]), 5).anyNegative).toBe(true);
    expect(rankBranches(names, new Map([["a", 150], ["b", 0]]), 5).anyNegative).toBe(false);
  });
  it("a provisional amount counts whenever it is not zero", () => {
    expect(hasProvisional(-1)).toBe(true);
    expect(hasProvisional(5)).toBe(true);
    expect(hasProvisional(0)).toBe(false);
  });
});
