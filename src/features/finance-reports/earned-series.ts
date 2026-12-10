// Earned and outstanding report (issue #323, docs/specs/reports.md section 6): the series registry. One entry
// per figure; the figure cards, the monthly trend, the branch comparison, the legend and the folded table follow
// it. All five are money, so they share a unit; earned revenue and cash are different measures and cash is not
// a series of this report. Earned to date and paid are cards only (cumulative: a bar per month would repeat them).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { EarnedOutstandingGroup } from "@/modules/records";

export type EarnedSeriesKey = "earnedInPeriod" | "earnedToDate" | "paid" | "receivedNotEarned" | "outstanding";

export type EarnedSeries = {
  /** Also the `hide=` value in the URL (only series with `chart: true` can be hidden). */
  key: EarnedSeriesKey;
  /** i18n key under earnedOutstanding.totals (card label) and earnedOutstanding.charts.series (short label). */
  i18nKey: EarnedSeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  value: (g: EarnedOutstandingGroup) => number;
  /** A bar of the monthly trend. */
  chart: boolean;
  /** A bar of the branch comparison. */
  branchCompare: boolean;
};

export const EARNED_SERIES: readonly EarnedSeries[] = [
  { key: "earnedInPeriod", i18nKey: "earnedInPeriod", color: "chart-1", pattern: "solid", value: (g) => g.earnedInPeriodVnd, chart: true, branchCompare: true },
  { key: "earnedToDate", i18nKey: "earnedToDate", color: "chart-neutral", pattern: "solid", value: (g) => g.earnedToDateVnd, chart: false, branchCompare: false },
  { key: "paid", i18nKey: "paid", color: "chart-neutral", pattern: "solid", value: (g) => g.paidVnd, chart: false, branchCompare: false },
  { key: "receivedNotEarned", i18nKey: "receivedNotEarned", color: "chart-2", pattern: "dots", value: (g) => g.receivedNotEarnedVnd, chart: true, branchCompare: true },
  { key: "outstanding", i18nKey: "outstanding", color: "chart-3", pattern: "diagonal", value: (g) => g.outstandingVnd, chart: true, branchCompare: true },
];

export const EARNED_CHART_SERIES = EARNED_SERIES.filter((s) => s.chart);
const CHART_KEYS = EARNED_CHART_SERIES.map((s) => s.key);

/** `hide=` against the chart series: unknown or non-chart values dropped; the last visible series is never hidden. */
export function parseEarnedHidden(raw: string | string[] | undefined): EarnedSeriesKey[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = CHART_KEYS.filter((k) => wanted.has(k));
  return hidden.length < CHART_KEYS.length ? hidden : [];
}

/** Next `hide` list when the legend item `key` is followed; null when that would hide the last visible series. */
export function toggleEarnedHidden(hidden: readonly EarnedSeriesKey[], key: EarnedSeriesKey): EarnedSeriesKey[] | null {
  if (hidden.includes(key)) return hidden.filter((k) => k !== key);
  if (CHART_KEYS.every((k) => k === key || hidden.includes(k))) return null;
  return [...hidden, key];
}

export function earnedVisible(series: readonly EarnedSeries[], hidden: readonly EarnedSeriesKey[]): EarnedSeries[] {
  return series.filter((s) => !hidden.includes(s.key));
}
