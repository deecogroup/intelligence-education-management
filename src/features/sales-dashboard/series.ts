// Sales dashboard trend (issue #324, docs/specs/reports.md section 6): the series registry. One entry per
// series; the two trend charts, their legends, the branch comparison and the folded table follow it. Revenue
// (money) and enrolments (count) are two charts, never one; each has its own target series ("Chỉ tiêu",
// neutral colour with a pattern). Pure.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";

export type TrendChartKey = "revenue" | "enrolments";
export type TrendSeriesKey = "revenue" | "revenueTarget" | "enrolments" | "enrolmentTarget";

export type TrendSeries = {
  /** Also the `hide=` value in the URL (only series with `hideable: true` can be hidden). */
  key: TrendSeriesKey;
  chart: TrendChartKey;
  /** i18n key under salesDashboard.trend.series. */
  i18nKey: TrendSeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  /** A target series: a month without a target has no bar at all (never zero). */
  target: boolean;
  /** The actual figure can never be hidden, so a chart always keeps one visible series. */
  hideable: boolean;
};

export const TREND_SERIES: readonly TrendSeries[] = [
  {
    key: "revenue",
    chart: "revenue",
    i18nKey: "revenue",
    color: "chart-1",
    pattern: "solid",
    target: false,
    hideable: false,
  },
  {
    key: "revenueTarget",
    chart: "revenue",
    i18nKey: "revenueTarget",
    color: "chart-neutral",
    pattern: "diagonal",
    target: true,
    hideable: true,
  },
  {
    key: "enrolments",
    chart: "enrolments",
    i18nKey: "enrolments",
    color: "chart-1",
    pattern: "solid",
    target: false,
    hideable: false,
  },
  {
    key: "enrolmentTarget",
    chart: "enrolments",
    i18nKey: "enrolmentTarget",
    color: "chart-neutral",
    pattern: "diagonal",
    target: true,
    hideable: true,
  },
];

export const TREND_CHARTS: readonly TrendChartKey[] = ["revenue", "enrolments"];
export const seriesOf = (chart: TrendChartKey): TrendSeries[] => TREND_SERIES.filter((s) => s.chart === chart);

const HIDEABLE = TREND_SERIES.filter((s) => s.hideable).map((s) => s.key);

/** `hide=` against the registry: unknown or non-hideable values are dropped. */
export function parseTrendHidden(raw: string | string[] | undefined): TrendSeriesKey[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  return HIDEABLE.filter((k) => wanted.has(k));
}

/** The next `hide` list when the legend item `key` is followed; null for a series that cannot be hidden. */
export function toggleTrendHidden(hidden: readonly TrendSeriesKey[], key: TrendSeriesKey): TrendSeriesKey[] | null {
  if (!HIDEABLE.includes(key)) return null;
  return hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];
}

export const visibleSeries = (series: readonly TrendSeries[], hidden: readonly TrendSeriesKey[]): TrendSeries[] => series.filter((s) => !hidden.includes(s.key));
