import { describe, expect, it } from "vitest";
import { MONEY_CHART_IDS, MONEY_COMPARE_SERIES, MONEY_SERIES, moneyChartSeries, parseMoneyHidden, toggleMoneyHidden } from "./money-series";

describe("money series registry", () => {
  it("has the seven figures of the contract, overdue last", () => {
    expect(MONEY_SERIES.map((s) => s.key)).toEqual(["earned", "collected", "receivedNotEarned", "outstanding", "refund", "discount", "overdue"]);
    expect(MONEY_SERIES.at(-1)!.value).toBeNull();
  });

  it("puts every month figure in exactly one trend chart, two series each", () => {
    for (const id of MONEY_CHART_IDS) expect(moneyChartSeries(id)).toHaveLength(2);
    expect(MONEY_SERIES.filter((s) => s.value && !s.chart)).toEqual([]);
  });

  it("compares earned, collected, refunds and discounts between branches", () => {
    expect(MONEY_COMPARE_SERIES.map((s) => s.key)).toEqual(["earned", "collected", "refund", "discount"]);
  });

  it("drills: discounts and nothing else have no list", () => {
    expect(MONEY_SERIES.filter((s) => s.drill === null).map((s) => s.key)).toEqual(["discount"]);
  });

  it("drops unknown hide values and never hides the last series of a chart", () => {
    expect(parseMoneyHidden("earned,bogus,overdue")).toEqual(["earned"]);
    expect(parseMoneyHidden("earned,collected")).toEqual([]);
    expect(parseMoneyHidden(["refund", "outstanding"])).toEqual(["outstanding", "refund"]);
    expect(parseMoneyHidden(undefined)).toEqual([]);
  });

  it("toggles a legend item; null when it would hide a chart's last series or has no chart", () => {
    expect(toggleMoneyHidden([], "earned")).toEqual(["earned"]);
    expect(toggleMoneyHidden(["earned"], "collected")).toBeNull();
    expect(toggleMoneyHidden(["earned"], "earned")).toEqual([]);
    expect(toggleMoneyHidden(["earned"], "refund")).toEqual(["earned", "refund"]);
    expect(toggleMoneyHidden([], "overdue")).toBeNull();
  });
});
