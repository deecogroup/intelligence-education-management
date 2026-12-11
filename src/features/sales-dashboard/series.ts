// Sales dashboard trend (issue #388, docs/specs/reports.md section 6): the series registry. The main trend is
// columns of Doanh số per month with the target as a dashed line, drawn only for months that have a target (never
// at zero). Both are solid (ADR 0014 Amendment 2: patterns only for the second and later bar series and the light
// provisional pattern); the target differs by being a dashed line, not by fill. Pure.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";

export type TrendSeriesKey = "revenue" | "revenueTarget";

export type TrendSeries = {
  key: TrendSeriesKey;
  /** i18n key under salesDashboard.trend.series. */
  i18nKey: TrendSeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  /** Columns are the figure; a dashed line is the target. */
  form: "columns" | "dashed-line";
};

export const TREND_SERIES: readonly TrendSeries[] = [
  { key: "revenue", i18nKey: "revenue", color: "chart-1", pattern: "solid", form: "columns" },
  { key: "revenueTarget", i18nKey: "revenueTarget", color: "chart-neutral", pattern: "solid", form: "dashed-line" },
];

export const seriesByKey = (key: TrendSeriesKey): TrendSeries => TREND_SERIES.find((s) => s.key === key)!;
