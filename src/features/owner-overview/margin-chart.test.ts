import { describe, expect, it } from "vitest";
import { buildMarginOverview, type MarginFlows } from "./margin-model";
import { branchRanking, costsExtras, costsIsEmpty, costsSpark, costsTrendGroups, COSTS_SERIES, COSTS_TREND_CHARTS, drawn, marginChange, shareOfRevenue } from "./margin-chart";
import { moneyMonths } from "./money-params";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = moneyMonths("2026-12");

describe("marginChange", () => {
  it("is a percentage of a positive previous month", () => {
    expect(marginChange(120, 100)).toEqual({ kind: "percent", direction: "up", percent: 20, change: 20 });
    expect(marginChange(75, 100)).toEqual({ kind: "percent", direction: "down", percent: 25, change: 25 });
  });
  it("says previous zero instead of a percentage of zero", () => {
    expect(marginChange(50, 0)).toEqual({ kind: "previousZero" });
    expect(marginChange(-50, 0)).toEqual({ kind: "previousZero" });
  });
  it("is a signed amount, not a percentage, when the previous month was negative", () => {
    expect(marginChange(-2, -10)).toEqual({ kind: "amount", direction: "up", change: 8 });
    expect(marginChange(30, -10)).toEqual({ kind: "amount", direction: "up", change: 40 });
    expect(marginChange(-30, -10)).toEqual({ kind: "amount", direction: "down", change: 20 });
  });
  it("is flat when equal, including both zero", () => {
    expect(marginChange(0, 0)).toEqual({ kind: "flat" });
    expect(marginChange(-5, -5)).toEqual({ kind: "flat" });
  });
});

it("shareOfRevenue is null without revenue or with a negative margin", () => {
  expect(shareOfRevenue(10, 0)).toBeNull();
  expect(shareOfRevenue(-25, 100)).toBeNull();
  expect(shareOfRevenue(0, 100)).toBe(0);
  expect(shareOfRevenue(33, 100)).toBe(33);
});
it("drawn never goes below zero", () => {
  expect(drawn(-5)).toBe(0);
  expect(drawn(7)).toBe(7);
});
it("the two trend charts differ by line style and marker inside each chart (greyscale)", () => {
  for (const keys of Object.values(COSTS_TREND_CHARTS)) {
    const s = keys.map((k) => COSTS_SERIES[k]);
    expect(new Set(s.map((x) => x.line)).size).toBe(s.length);
    expect(new Set(s.map((x) => x.marker)).size).toBe(s.length);
  }
});

const earned = (month: string, parts: Record<string, number>) =>
  ({
    month,
    from: "",
    to: "",
    rounding: "none",
    lines: [],
    totals: { lineCount: 0, noPriceCount: 0, earnedInPeriodVnd: Object.values(parts).reduce((a, b) => a + b, 0), earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0 },
    byBranch: Object.fromEntries(Object.entries(parts).map(([id, v]) => [id, { lineCount: 0, noPriceCount: 0, earnedInPeriodVnd: v, earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0 }])),
  }) as never;
const cell = (m: string, b: string, approved: number) => ({ branchId: b, month: m, approvedVnd: approved, approvedStatementCount: 1, approvedTeacherCount: 1, draftVnd: 0, draftStatementCount: 0, draftTeacherCount: 0, unpricedLineCount: 0, provisional: false });
const flows = (): MarginFlows =>
  ({
    earned: MONTHS.map((m) => earned(m, { [A]: 100, [B]: 50 })),
    payCommission: { pay: { rows: MONTHS.flatMap((m) => [cell(m, A, 30), cell(m, B, 60)]), byMonth: {}, total: {} }, commission: { rows: [], byMonth: {}, total: {} } },
    messages: [{ branchId: A, courseId: null, month: "2026-11", costVnd: 5, messageCount: 7, zeroCostCount: 0 }, { branchId: B, courseId: null, month: "2026-11", costVnd: 5, messageCount: 3, zeroCostCount: 0 }],
    discounts: { from: MONTHS[0], to: "2026-12", cells: [{ month: "2026-11", branchId: A, lineCount: 2, discountVnd: 9 }] },
    rewards: { from: MONTHS[0], to: "2026-12", cells: [{ month: "2026-11", branchId: B, rewardCount: 4, rewardVnd: 1, unvaluedCount: 1 }] },
    courseCosts: [],
  }) as never;
const overview = () => buildMarginOverview({ month: "2026-11", currentMonth: "2026-12", branches: [{ id: A, name: "Chi nhánh A" }, { id: B, name: "Chi nhánh B" }], flows: flows(), courseNames: {} });

describe("overview helpers", () => {
  it("the trend has 12 months, a negative margin keeps its real value in the line data", () => {
    const g = costsTrendGroups(overview(), ["earned", "margin"]);
    expect(g).toHaveLength(12);
    expect(g[0].key).toBe(MONTHS[1]);
    // branch B: 50 - 60 = -10; branch A: 100 - 30 = 70; together 150 - 90 = 60
    expect(g[0].real.margin).toBe(60);
    expect(g[11].provisional).toBe(true);
  });
  it("ranks branches by margin, largest first", () => {
    expect(branchRanking(overview()).map((b) => [b.name, b.figures.marginVnd])).toEqual([["Chi nhánh A", 65], ["Chi nhánh B", -15]]);
  });
  it("sparkline leaves the open month out", () => {
    const o = overview();
    expect(costsSpark(o, (f) => f.earnedVnd, null)).toHaveLength(6);
    const dec = buildMarginOverview({ month: "2026-12", currentMonth: "2026-12", branches: o.branches, flows: flows(), courseNames: {} });
    expect(costsSpark(dec, (f) => f.earnedVnd, null)).toHaveLength(6);
  });
  it("counts discounts, rewards and messages of the month and the branches asked for", () => {
    expect(costsExtras(flows(), "2026-11", [A, B])).toEqual({ discountCount: 2, rewardCount: 4, messageCount: 10 });
    expect(costsExtras(flows(), "2026-11", [A])).toEqual({ discountCount: 2, rewardCount: 0, messageCount: 7 });
    expect(costsExtras(flows(), "2026-10", [A, B])).toEqual({ discountCount: 0, rewardCount: 0, messageCount: 0 });
  });
  it("is empty only when nothing happened", () => {
    expect(costsIsEmpty(overview())).toBe(false);
    const f = flows();
    f.earned = MONTHS.map((m) => earned(m, {}));
    f.payCommission = { pay: { rows: [], byMonth: {}, total: {} }, commission: { rows: [], byMonth: {}, total: {} } } as never;
    expect(costsIsEmpty(buildMarginOverview({ month: "2026-11", currentMonth: "2026-12", branches: overview().branches, flows: { ...f, messages: [] }, courseNames: {} }))).toBe(true);
  });
});
