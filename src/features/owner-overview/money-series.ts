// Owner business performance, money section (issue #156, docs/specs/reports.md section 6): the series
// registry. One entry per figure; the cards, the three trend charts, the branch comparison, the legends and
// the folded table all follow it. Money only, one unit per chart, never stacked. Every figure has its own
// colour AND pattern (greyscale: the pattern carries the difference, issue #331). `overdue` is today's figure:
// a card and a bar list, never a trend bar.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { MoneyFigures } from "./money-model";

export type MoneySeriesKey = "earned" | "collected" | "receivedNotEarned" | "outstanding" | "refund" | "discount" | "overdue";
/** Where a figure opens: the earned report, the cash report (collected), the refunds list, the overdue list, or nowhere (discount). */
export type MoneyDrill = "earned" | "collected" | "refunds" | "overdue" | null;
export type MoneyChartId = "revenue" | "adjustments" | "balances";

export type MoneySeries = {
  /** Also the `hide=` value in the URL (only series with a `chart` can be hidden). */
  key: MoneySeriesKey;
  /** Card label key under ownerOverview.money.figures; the short chart label is under ownerOverview.money.charts.series. */
  i18nKey: MoneySeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  /** null for the overdue figure (as of today, not a month figure). */
  value: ((f: MoneyFigures) => number) | null;
  /** The trend chart this series is a bar of. */
  chart: MoneyChartId | null;
  /** A bar of the branch comparison. */
  branchCompare: boolean;
  drill: MoneyDrill;
};

export const MONEY_SERIES: readonly MoneySeries[] = [
  { key: "earned", i18nKey: "earned", color: "chart-1", pattern: "solid", value: (f) => f.earnedVnd, chart: "revenue", branchCompare: true, drill: "earned" },
  { key: "collected", i18nKey: "collected", color: "chart-2", pattern: "dots", value: (f) => f.collectedVnd, chart: "revenue", branchCompare: true, drill: "collected" },
  { key: "receivedNotEarned", i18nKey: "receivedNotEarned", color: "chart-5", pattern: "vertical", value: (f) => f.receivedNotEarnedVnd, chart: "balances", branchCompare: false, drill: "earned" },
  { key: "outstanding", i18nKey: "outstanding", color: "chart-neutral", pattern: "cross", value: (f) => f.outstandingVnd, chart: "balances", branchCompare: false, drill: "earned" },
  { key: "refund", i18nKey: "refund", color: "chart-3", pattern: "diagonal", value: (f) => f.refundVnd, chart: "adjustments", branchCompare: true, drill: "refunds" },
  { key: "discount", i18nKey: "discount", color: "chart-4", pattern: "horizontal", value: (f) => f.discountVnd, chart: "adjustments", branchCompare: true, drill: null },
  { key: "overdue", i18nKey: "overdue", color: "chart-3", pattern: "solid", value: null, chart: null, branchCompare: false, drill: "overdue" },
];

export const MONEY_CHART_IDS: readonly MoneyChartId[] = ["revenue", "adjustments", "balances"];

/** The series of one trend chart, in registry order. */
export const moneyChartSeries = (chart: MoneyChartId): MoneySeries[] => MONEY_SERIES.filter((s) => s.chart === chart);

/** The series drawn in the branch comparison. */
export const MONEY_COMPARE_SERIES = MONEY_SERIES.filter((s) => s.branchCompare);

const CHART_KEYS = MONEY_SERIES.filter((s) => s.chart !== null).map((s) => s.key);

/** `hide=` against the chart series: unknown values dropped; a chart never loses its last visible series. */
export function parseMoneyHidden(raw: string | string[] | undefined): MoneySeriesKey[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = CHART_KEYS.filter((k) => wanted.has(k));
  return hidden.filter((k) => {
    const chart = MONEY_SERIES.find((s) => s.key === k)!.chart!;
    return moneyChartSeries(chart).some((s) => !hidden.includes(s.key));
  });
}

/** Next `hide` list when the legend item `key` is followed; null when that would hide the last visible series of its chart. */
export function toggleMoneyHidden(hidden: readonly MoneySeriesKey[], key: MoneySeriesKey): MoneySeriesKey[] | null {
  if (hidden.includes(key)) return hidden.filter((k) => k !== key);
  const chart = MONEY_SERIES.find((s) => s.key === key)?.chart;
  if (!chart) return null;
  if (moneyChartSeries(chart).every((s) => s.key === key || hidden.includes(s.key))) return null;
  return [...hidden, key];
}

export const moneyVisible = (series: readonly MoneySeries[], hidden: readonly MoneySeriesKey[]): MoneySeries[] => series.filter((s) => !hidden.includes(s.key));
