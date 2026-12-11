import { describe, expect, it } from "vitest";
import { drawn, moneyBranchGroups, moneyCards, moneyDrillHref, MONEY_MORE_IS_BETTER, moneyMonthlyGroups, moneySpark, overdueBucketLink, trendMonths } from "./money-chart";
import { buildMoneyOverview, zeroMoney, type OwnerMoneyOverview } from "./money-model";
import { moneyMonths } from "./money-params";
import { MONEY_SERIES, moneyChartSeries } from "./money-series";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = moneyMonths("2026-12");

function overview(): OwnerMoneyOverview {
  const o = buildMoneyOverview({
    month: "2026-12",
    currentMonth: "2026-12",
    branches: [
      { id: A, name: "A" },
      { id: B, name: "B" },
    ],
    earned: MONTHS.map((m) => ({ month: m, from: "", to: "", rounding: "none" as never, lines: [], totals: { lineCount: 0, noPriceCount: 0, earnedInPeriodVnd: 0, earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0 }, byBranch: {} })),
    flows: { cash: { rows: [], total: {} as never }, discounts: { from: MONTHS[0], to: "2026-12", cells: [] }, overdue: [] },
  });
  // Values by hand: earned 100 this month, 80 last month, 0 a year ago.
  o.months[12].total = { ...zeroMoney(), earnedVnd: 100, discountVnd: 5, refundVnd: -3 };
  o.months[11].total = { ...zeroMoney(), earnedVnd: 80 };
  o.months[12].byBranch[A] = { ...zeroMoney(), earnedVnd: 60 };
  o.months[12].byBranch[B] = { ...zeroMoney(), earnedVnd: 40 };
  return o;
}

describe("money chart data", () => {
  it("trend = the last 12 months; the first of the 13 is only the reference", () => {
    const o = overview();
    expect(trendMonths(o)).toEqual(MONTHS.slice(1));
    expect(moneyMonthlyGroups(o, moneyChartSeries("revenue"))).toHaveLength(12);
  });

  it("never draws a negative value", () => {
    expect(drawn(-5)).toBe(0);
    const g = moneyMonthlyGroups(overview(), moneyChartSeries("adjustments"));
    expect(g[11].values).toEqual({ refund: 0, discount: 5 });
  });

  it("branch groups follow the branch order and the chosen month", () => {
    const g = moneyBranchGroups(overview(), MONEY_SERIES.filter((s) => s.branchCompare));
    expect(g.map((x) => x.key)).toEqual([A, B]);
    expect(g[0].values.earned).toBe(60);
    expect(g[1].values.earned).toBe(40);
  });

  it("cards: change against last month and the same month last year; zero previous stays a zero (no percentage)", () => {
    const earned = moneyCards(overview(), MONEY_SERIES, null).find((c) => c.series.key === "earned")!;
    expect(earned.value).toBe(100);
    expect(earned.provisional).toBe(true);
    expect(earned.changes.map((c) => [c.label, c.month, c.change.previous, c.change.change, c.change.percent])).toEqual([
      ["lastMonth", "2026-11", 80, 20, 25],
      ["lastYear", "2025-12", 0, 100, null],
    ]);
  });

  it("the overdue card is today's total with no change and is never provisional", () => {
    const o = overview();
    o.overdue.total.total.amountVnd = 123;
    const card = moneyCards(o, MONEY_SERIES, null).at(-1)!;
    expect(card.series.key).toBe("overdue");
    expect(card.value).toBe(123);
    expect(card.changes).toEqual([]);
    expect(card.provisional).toBe(false);
  });

  it("a card of one branch reads that branch's figures", () => {
    const earned = moneyCards(overview(), MONEY_SERIES, A).find((c) => c.series.key === "earned")!;
    expect(earned.value).toBe(60);
  });

  describe("drill-down links", () => {
    it("earned, received-not-earned and outstanding open the earned report for the month and branch", () => {
      expect(moneyDrillHref("earned", 5, "2026-11", null)).toBe("/staff/reports/earned-outstanding?month=2026-11");
      expect(moneyDrillHref("earned", 5, "2026-11", A)).toBe(`/staff/reports/earned-outstanding?branch=${A}&month=2026-11`);
    });
    it("collected opens the cash report for that single month", () => {
      expect(moneyDrillHref("collected", 5, "2026-11", null)).toBe("/staff/reports/cash-collected?from=2026-11&to=2026-11");
      expect(moneyDrillHref("collected", 5, "2026-11", B)).toBe(`/staff/reports/cash-collected?branch=${B}&from=2026-11&to=2026-11`);
    });
    it("refunds open the refunds list of that month", () => {
      expect(moneyDrillHref("refunds", 5, "2026-11", A)).toBe(`/staff/reports/cash-collected?branch=${A}&from=2026-11&to=2026-11#cash-detail-refunds`);
    });
    it("overdue opens the overdue list (month ignored), a bucket its age filter", () => {
      expect(moneyDrillHref("overdue", 5, "2026-11", null)).toBe("/staff/tuition/overdue");
      expect(moneyDrillHref("overdue", 5, "2026-11", A)).toBe(`/staff/tuition/overdue?branch=${A}`);
      expect(overdueBucketLink({ bucket: "30+", amountVnd: 5 }, A)).toBe(`/staff/tuition/overdue?branch=${A}&age=30%2B`);
    });
    it("no link for a value of 0 or less, and none for discounts (no list yet)", () => {
      for (const d of ["earned", "collected", "refunds", "overdue"] as const) {
        expect(moneyDrillHref(d, 0, "2026-11", null)).toBeNull();
        expect(moneyDrillHref(d, -1, "2026-11", null)).toBeNull();
      }
      expect(moneyDrillHref(null, 999, "2026-11", null)).toBeNull();
      expect(overdueBucketLink({ bucket: "0-7", amountVnd: 0 }, null)).toBeNull();
    });
  });

  it("tile sparkline: the last six months up to the chosen month, per scope; none for overdue", () => {
    const o = overview();
    const earned = MONEY_SERIES.find((x) => x.key === "earned")!;
    expect(moneySpark(o, earned, null)).toEqual([0, 0, 0, 0, 80, 100]);
    expect(moneySpark(o, earned, A)).toEqual([0, 0, 0, 0, 0, 60]);
    expect(moneySpark(o, earned, "unknown-branch")).toEqual([0, 0, 0, 0, 0, 0]);
    expect(moneySpark(o, MONEY_SERIES.find((x) => x.key === "overdue")!, null)).toEqual([]);
  });

  it("which way is good news: cash and revenue up, outstanding, overdue and refunds down, no judgement for the rest", () => {
    expect(MONEY_MORE_IS_BETTER).toMatchObject({ earned: true, collected: true, outstanding: false, overdue: false, refund: false, receivedNotEarned: null, discount: null });
  });
});
