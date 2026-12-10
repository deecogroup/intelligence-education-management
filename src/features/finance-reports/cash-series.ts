// Cash collected report (issue #322, docs/specs/reports.md section 6): the series registry. One entry
// per figure; the figure cards, the monthly chart, the branch comparison, the legend and the folded
// table all follow it. Cash, refunds and net are money in one chart; transfers and pauses are cards
// only (transfers are carried tuition, never added to cash; pauses are counts: another unit).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { PaymentMethod } from "@/db/schema";
import type { CashFigures } from "./cash-model";

export type CashSeriesKey = "collected" | "refund" | "net" | "transferOut" | "transferIn" | "pausesStarted";
/** The list behind a figure: the refunds, transfers or pauses list of the page; null = no list exists (plain text). */
export type CashDrill = "refunds" | "transfers" | "pauses" | null;

export type CashSeries = {
  /** Also the `hide=` value in the URL (only series with `chart: true` can be hidden). */
  key: CashSeriesKey;
  /** i18n key under cashReport.totals (the card label) and cashReport.charts.series (the short chart label). */
  i18nKey: CashSeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  unit: "money" | "count";
  value: (f: CashFigures) => number;
  /** A bar of the monthly trend. */
  chart: boolean;
  /** A bar of the branch comparison. */
  branchCompare: boolean;
  drill: CashDrill;
};

export const CASH_SERIES: readonly CashSeries[] = [
  { key: "collected", i18nKey: "collected", color: "chart-1", pattern: "solid", unit: "money", value: (f) => f.collectedVnd, chart: true, branchCompare: true, drill: null },
  { key: "refund", i18nKey: "refund", color: "chart-3", pattern: "diagonal", unit: "money", value: (f) => f.refundVnd, chart: true, branchCompare: true, drill: "refunds" },
  { key: "net", i18nKey: "net", color: "chart-2", pattern: "dots", unit: "money", value: (f) => f.netVnd, chart: true, branchCompare: false, drill: null },
  { key: "transferOut", i18nKey: "transferOut", color: "chart-neutral", pattern: "solid", unit: "money", value: (f) => f.transferOutVnd, chart: false, branchCompare: false, drill: "transfers" },
  { key: "transferIn", i18nKey: "transferIn", color: "chart-neutral", pattern: "solid", unit: "money", value: (f) => f.transferInVnd, chart: false, branchCompare: false, drill: "transfers" },
  { key: "pausesStarted", i18nKey: "pausesStarted", color: "chart-neutral", pattern: "solid", unit: "count", value: (f) => f.pausesStarted, chart: false, branchCompare: false, drill: "pauses" },
];

export const CASH_CHART_SERIES = CASH_SERIES.filter((s) => s.chart);
const CHART_KEYS = CASH_CHART_SERIES.map((s) => s.key);

/** `hide=` against the chart series: unknown or non-chart values dropped; the last visible series is never hidden. */
export function parseCashHidden(raw: string | string[] | undefined): CashSeriesKey[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = CHART_KEYS.filter((k) => wanted.has(k));
  return hidden.length < CHART_KEYS.length ? hidden : [];
}

/** Next `hide` list when the legend item `key` is followed; null when that would hide the last visible series. */
export function toggleCashHidden(hidden: readonly CashSeriesKey[], key: CashSeriesKey): CashSeriesKey[] | null {
  if (hidden.includes(key)) return hidden.filter((k) => k !== key);
  if (CHART_KEYS.every((k) => k === key || hidden.includes(k))) return null;
  return [...hidden, key];
}

export function cashVisible(series: readonly CashSeries[], hidden: readonly CashSeriesKey[]): CashSeries[] {
  return series.filter((s) => !hidden.includes(s.key));
}

/** Payment methods in the order of the table, with the figure each reads. */
export const CASH_METHODS: readonly PaymentMethod[] = ["cash", "bank_transfer", "card", "other"];
