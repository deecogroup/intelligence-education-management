// Earned and outstanding report (issue #323, #386, docs/specs/reports.md section 6): the series registry. One entry
// per figure; the tiles, the monthly trend and the folded table follow it. All five are money, so they share a unit;
// earned revenue and cash are different measures and cash is not a series of this report. Earned to date and paid
// are table columns only (cumulative: a point per month would repeat them). Outstanding is a balance, of another size
// than the monthly flows, so it is a tile with a sparkline and not a line of the trend (report-dashboards.md section 4).
// Fills are solid; the trend is a `TrendLine`, whose series differ by line style and marker (never by pattern).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { LineStyle, MarkerShape } from "@/components/charts/trend-line";
import type { EarnedOutstandingGroup } from "@/modules/records";

export type EarnedSeriesKey = "earnedInPeriod" | "earnedToDate" | "paid" | "receivedNotEarned" | "outstanding";

export type EarnedSeries = {
  key: EarnedSeriesKey;
  /** i18n key under earnedOutstanding.totals (table column label) and earnedOutstanding.charts.series (short label). */
  i18nKey: EarnedSeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  line: LineStyle;
  marker: MarkerShape;
  value: (g: EarnedOutstandingGroup) => number;
  /** A line of the monthly trend. */
  chart: boolean;
  /** A tile with a delta chip and a sparkline. */
  tile: boolean;
  /** Whether a rise is welcome (true), unwelcome (false) or neither (null): the colour of the delta chip. */
  moreIsBetter: boolean | null;
};

export const EARNED_SERIES: readonly EarnedSeries[] = [
  { key: "earnedInPeriod", i18nKey: "earnedInPeriod", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: (g) => g.earnedInPeriodVnd, chart: true, tile: true, moreIsBetter: true },
  { key: "earnedToDate", i18nKey: "earnedToDate", color: "chart-neutral", pattern: "solid", line: "solid", marker: "circle", value: (g) => g.earnedToDateVnd, chart: false, tile: false, moreIsBetter: true },
  { key: "paid", i18nKey: "paid", color: "chart-neutral", pattern: "solid", line: "solid", marker: "circle", value: (g) => g.paidVnd, chart: false, tile: false, moreIsBetter: true },
  { key: "receivedNotEarned", i18nKey: "receivedNotEarned", color: "chart-3", pattern: "solid", line: "dashed", marker: "square", value: (g) => g.receivedNotEarnedVnd, chart: true, tile: true, moreIsBetter: null },
  { key: "outstanding", i18nKey: "outstanding", color: "chart-2", pattern: "solid", line: "solid", marker: "circle", value: (g) => g.outstandingVnd, chart: false, tile: true, moreIsBetter: false },
];

export const EARNED_CHART_SERIES = EARNED_SERIES.filter((s) => s.chart);
export const EARNED_TILE_SERIES = EARNED_SERIES.filter((s) => s.tile);
