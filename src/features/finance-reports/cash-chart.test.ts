import { describe, expect, it } from "vitest";
import { cashBranchGroups, cashCards, cashDrillHref, cashMethodSplit, cashMonthlyGroups, cashSpark, cashCourseRanking, refundSharesTrend, sharePercent } from "./cash-chart";
import { buildCashReport } from "./cash-model";
import { CASH_CHART_SERIES, CASH_SERIES } from "./cash-series";
import { monthsBetween } from "./cash-params";
import { previousMonthRange } from "./pay-commission-chart";

const branches = [
  { id: "b1", name: "Cơ sở 1 (mẫu)" },
  { id: "b2", name: "Cơ sở 2 (mẫu)" },
];
const input = {
  from: "2026-01",
  to: "2026-03",
  branches,
  payments: [
    { branchId: "b1", month: "2026-01", method: "cash" as const, count: 2, amountVnd: 1_250_000 },
    { branchId: "b1", month: "2026-01", method: "bank_transfer" as const, count: 1, amountVnd: 3_000_000 },
    { branchId: "b2", month: "2026-01", method: "card" as const, count: 1, amountVnd: 500_000 },
    { branchId: "b2", month: "2026-02", method: "other" as const, count: 1, amountVnd: 700_001 },
  ],
  refunds: [
    { branchId: "b1", month: "2026-01", count: 1, amountVnd: 400_000 },
    { branchId: "b2", month: "2026-02", count: 1, amountVnd: 1_000_000 },
  ],
  // Carried money: never part of cash collected.
  transfers: [{ branchId: "b1", month: "2026-02", direction: "out" as const, count: 1, amountVnd: 9_000_000 }],
  pauses: [{ branchId: "b1", startsOn: "2026-02-03", endsOn: "2026-02-20" }],
};
const model = buildCashReport(input);

// Cash, refunds and net: the money series of the tiles (net is a tile, not a bar).
const MONEY3 = CASH_SERIES.slice(0, 3);

describe("cash monthly groups", () => {
  const groups = cashMonthlyGroups(["2026-01", "2026-02", "2026-03"], model.rows, MONEY3);
  it("sums the branches per month, a month without activity is zeros", () => {
    expect(groups).toEqual([
      { key: "2026-01", values: { collected: 4_750_000, refund: 400_000, net: 4_350_000 } },
      { key: "2026-02", values: { collected: 700_001, refund: 1_000_000, net: -299_999 } },
      { key: "2026-03", values: { collected: 0, refund: 0, net: 0 } },
    ]);
  });
  it("keeps a negative net signed (the bar is not drawn, the value is kept)", () => {
    expect(groups[1].values.net).toBe(-299_999);
  });
  it("adds up to the range total shown in the table, to the dong", () => {
    for (const s of MONEY3) expect(groups.reduce((n, g) => n + g.values[s.key], 0)).toBe(s.value(model.total));
  });
  it("never puts carried transfer money into cash collected", () => {
    expect(groups.reduce((n, g) => n + g.values.collected, 0)).toBe(5_450_001);
    expect(model.total.transferOutVnd).toBe(9_000_000);
  });
  it("equals the combined row of the table month by month when there is more than one branch", () => {
    for (const g of groups) {
      const combined = model.rows.find((r) => r.branchId === null && r.month === g.key)!;
      expect(g.values.collected).toBe(combined.collectedVnd);
      expect(g.values.refund).toBe(combined.refundVnd);
      expect(g.values.net).toBe(combined.netVnd);
    }
  });
  it("works with one branch (no combined row exists)", () => {
    const one = buildCashReport({ ...input, branches: [branches[0]], payments: input.payments.filter((p) => p.branchId === "b1"), refunds: [input.refunds[0]], transfers: [], pauses: [] });
    expect(one.rows.every((r) => r.branchId !== null)).toBe(true);
    expect(cashMonthlyGroups(["2026-01"], one.rows, MONEY3)[0].values).toEqual({ collected: 4_250_000, refund: 400_000, net: 3_850_000 });
  });
  it("one month gives one group", () => {
    expect(cashMonthlyGroups(["2026-01"], model.rows, MONEY3)).toHaveLength(1);
  });
});

describe("cash branch groups", () => {
  const compare = CASH_CHART_SERIES;
  it("compares cash collected and refunds per branch over the range", () => {
    expect(compare.map((s) => s.key)).toEqual(["collected", "refund"]);
    expect(cashBranchGroups(branches, model.rows, compare)).toEqual([
      { key: "b1", values: { collected: 4_250_000, refund: 400_000 } },
      { key: "b2", values: { collected: 1_200_001, refund: 1_000_000 } },
    ]);
  });
  it("lists only the branches given, so a branch the user may not read is absent", () => {
    const only = cashBranchGroups([branches[1]], model.rows, compare);
    expect(only.map((g) => g.key)).toEqual(["b2"]);
    expect(JSON.stringify(only)).not.toContain("4250000");
  });
  it("sums to the range total", () => {
    const g = cashBranchGroups(branches, model.rows, compare);
    expect(g.reduce((n, x) => n + x.values.collected, 0)).toBe(model.total.collectedVnd);
  });
});

describe("cash method split", () => {
  it("splits cash collected by method; amounts add up to it and shares are whole percents", () => {
    const split = cashMethodSplit(model.total);
    expect(split.map((s) => s.method)).toEqual(["cash", "bank_transfer", "card", "other"]);
    expect(split.map((s) => s.amountVnd)).toEqual([1_250_000, 3_000_000, 500_000, 700_001]);
    expect(split.reduce((n, s) => n + s.amountVnd, 0)).toBe(model.total.collectedVnd);
    expect(split.map((s) => s.percent)).toEqual([23, 55, 9, 13]);
  });
  it("shows 0 percent everywhere when nothing was collected", () => {
    expect(cashMethodSplit(buildCashReport({ ...input, payments: [] }).total).every((s) => s.percent === 0)).toBe(true);
  });
});

describe("cash cards and previous period", () => {
  const prev = buildCashReport({ ...input, from: "2025-10", to: "2025-12", payments: [{ branchId: "b1", month: "2025-12", method: "cash", count: 1, amountVnd: 4_000_000 }], refunds: [], transfers: [], pauses: [] });
  it("the previous period has the same number of months, just before the range", () => {
    expect(previousMonthRange("2026-01", "2026-03")).toEqual({ from: "2025-10", to: "2025-12" });
    expect(previousMonthRange("2026-03", "2026-03")).toEqual({ from: "2026-02", to: "2026-02" });
  });
  it("one card per registry series with the change against the previous total", () => {
    const cards = cashCards(CASH_SERIES, model.total, prev.total);
    expect(cards.map((c) => c.series.key)).toEqual(["collected", "refund", "net", "transfers", "pausesStarted"]);
    const by = Object.fromEntries(cards.map((c) => [c.series.key, c]));
    expect(by.collected.value).toBe(5_450_001);
    expect(by.collected.change).toMatchObject({ previous: 4_000_000, change: 1_450_001, percent: 36 });
    // previous period zero: no percentage
    expect(by.refund.change).toMatchObject({ previous: 0, percent: null });
    expect(by.pausesStarted.value).toBe(1);
    expect(by.transfers.value).toBe(model.total.transferOutCount);
  });
});

describe("cash series registry", () => {
  it("every chart series has a distinct colour+pattern; only the first is solid", () => {
    const sig = CASH_CHART_SERIES.map((s) => `${s.color}/${s.pattern}`);
    expect(new Set(sig).size).toBe(sig.length);
    expect(CASH_CHART_SERIES[0].pattern).toBe("solid");
    expect(CASH_CHART_SERIES.slice(1).every((s) => s.pattern !== "solid" && s.pattern !== "cross")).toBe(true);
  });
  it("tile-only series are solid", () => {
    expect(CASH_SERIES.filter((s) => !s.chart).every((s) => s.pattern === "solid")).toBe(true);
  });
});

describe("similar size, sparkline, course ranking", () => {
  it("refunds share the trend only when their peak is at least a fifth of cash's", () => {
    expect(refundSharesTrend([40_000_000, 30_000_000], [1_000_000, 0])).toBe(false);
    expect(refundSharesTrend([40_000_000, 30_000_000], [10_000_000, 2_000_000])).toBe(true);
    expect(refundSharesTrend([40_000_000], [7_999_999])).toBe(false);
    expect(refundSharesTrend([40_000_000], [8_000_000])).toBe(true);
    expect(refundSharesTrend([0, 0], [5])).toBe(false);
    expect(refundSharesTrend([5], [0, 0])).toBe(false);
  });
  it("a tile's sparkline is its value per month, zeros included", () => {
    const spark = cashSpark(monthsBetween("2026-01", "2026-03"), model.rows, CASH_SERIES[0]);
    expect(spark).toHaveLength(3);
    expect(spark.reduce((a, b) => a + b, 0)).toBe(model.total.collectedVnd);
  });
  it("ranks courses by cash, folds the rest and drops zero courses", () => {
    const c = (id: string, name: string, amountVnd: number) => ({ courseId: id, name, amountVnd, paymentCount: 1 });
    const r = cashCourseRanking([c("a", "B", 100), c("b", "A", 100), c("c", "C", 300), c("d", "D", 50), c("e", "E", 0)], 2);
    expect(r.top.map((x) => x.courseId)).toEqual(["c", "b"]);
    expect(r.rest).toEqual({ count: 2, amountVnd: 150 });
    expect(cashCourseRanking([c("a", "A", 1)], 5).rest).toBeNull();
  });
  it("share is a whole percent, null of nothing", () => {
    expect(sharePercent(1, 3)).toBe(33);
    expect(sharePercent(0, 0)).toBeNull();
  });
});

describe("cashDrillHref", () => {
  const view = { from: "2026-01", to: "2026-03" };
  it("a month bar opens that month's list at its anchor", () => {
    expect(cashDrillHref("refunds", 500, view, "2026-02", null)).toBe("/staff/reports/cash-collected?from=2026-02&to=2026-02#cash-detail-refunds");
  });
  it("a branch bar keeps the branch and the whole range", () => {
    expect(cashDrillHref("refunds", 500, view, null, "b1")).toBe("/staff/reports/cash-collected?branch=b1&from=2026-01&to=2026-03#cash-detail-refunds");
  });
  it("a card opens the range, scoped to the viewed branch", () => {
    expect(cashDrillHref("transfers", 1, view, null, null)).toBe("/staff/reports/cash-collected?from=2026-01&to=2026-03#cash-detail-transfers");
    expect(cashDrillHref("pauses", 2, view, null, "b2")).toBe("/staff/reports/cash-collected?branch=b2&from=2026-01&to=2026-03#cash-detail-pauses");
  });
  it("no list behind the figure: no link", () => {
    expect(cashDrillHref(null, 500, view, "2026-02", null)).toBeNull();
  });
  it("a value of 0 is not a link", () => {
    expect(cashDrillHref("refunds", 0, view, "2026-02", null)).toBeNull();
  });
});
