// Owner business performance, teaching section (issue #158): the figure registry. One entry per figure; the tiles, the progress
// bars, the trends, the branch comparison, the drill-downs and the folded table all follow it. Counts and rates only: no tuition,
// pay, pay rate or commission figure. The two trend charts are grouped bars: the first series of a chart is solid, the second has a
// pattern (never colour alone). The comparison bars (the five rates) differ by pattern: first solid, later ones patterned.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { FigureUnit } from "./students-series";
import { attendanceRate, fillRate, roomUsage, sameDayReportRate, type TeachingFigures } from "./teaching-model";

export type TeachingSeriesKey = "fillRate" | "roomUsage" | "attendanceRate" | "cancelled" | "substituted" | "sameDayReports" | "makeupOutstanding" | "makeupExpired";
/** Where a teaching figure opens: a sessions list (all, late reports, cancelled, substituted), the rooms list, or a make-up credits list. */
export type TeachingDrill = "sessions" | "late" | "cancelled" | "substituted" | "rooms" | "makeupOutstanding" | "makeupExpired";
export type TeachingTrend = "sessions" | "makeup";

export type TeachingSeries = {
  key: TeachingSeriesKey;
  /** Label key under ownerOverview.teaching.figures / .kpi. */
  i18nKey: TeachingSeriesKey;
  unit: Extract<FigureUnit, "count" | "percent">;
  color: ChartColor;
  pattern: ChartPattern;
  /** null: the figure does not exist (a rate with a zero denominator). */
  value: (f: TeachingFigures) => number | null;
  drill: TeachingDrill;
  /** Whether a rise is welcome (true), unwelcome (false) or neither (null): the colour of the change chip (defaults row 399). */
  moreIsBetter: boolean | null;
  /** The monthly trend the figure is a bar of, if any. */
  trend: TeachingTrend | null;
  /** A progress bar (a rate with its counts printed). */
  bar: boolean;
  /** A bar of the branch comparison panel. */
  compare: boolean;
};

export const TEACHING_SERIES: readonly TeachingSeries[] = [
  { key: "fillRate", i18nKey: "fillRate", unit: "percent", color: "chart-1", pattern: "solid", value: fillRate, drill: "sessions", moreIsBetter: true, trend: null, bar: true, compare: true },
  { key: "roomUsage", i18nKey: "roomUsage", unit: "percent", color: "chart-2", pattern: "diagonal", value: roomUsage, drill: "rooms", moreIsBetter: true, trend: null, bar: true, compare: true },
  { key: "attendanceRate", i18nKey: "attendanceRate", unit: "percent", color: "chart-3", pattern: "dots", value: attendanceRate, drill: "sessions", moreIsBetter: true, trend: null, bar: true, compare: true },
  { key: "cancelled", i18nKey: "cancelled", unit: "count", color: "chart-1", pattern: "solid", value: (f) => f.cancelled, drill: "cancelled", moreIsBetter: false, trend: "sessions", bar: false, compare: false },
  { key: "substituted", i18nKey: "substituted", unit: "count", color: "chart-2", pattern: "diagonal", value: (f) => f.substituted, drill: "substituted", moreIsBetter: false, trend: "sessions", bar: false, compare: false },
  { key: "sameDayReports", i18nKey: "sameDayReports", unit: "percent", color: "chart-4", pattern: "horizontal", value: sameDayReportRate, drill: "late", moreIsBetter: true, trend: null, bar: true, compare: true },
  { key: "makeupOutstanding", i18nKey: "makeupOutstanding", unit: "count", color: "chart-1", pattern: "solid", value: (f) => f.makeupOutstanding, drill: "makeupOutstanding", moreIsBetter: false, trend: "makeup", bar: false, compare: false },
  { key: "makeupExpired", i18nKey: "makeupExpired", unit: "count", color: "chart-3", pattern: "dots", value: (f) => f.makeupExpired, drill: "makeupExpired", moreIsBetter: false, trend: "makeup", bar: false, compare: false },
];

export const TEACHING_TREND_SERIES = (trend: TeachingTrend): readonly TeachingSeries[] => TEACHING_SERIES.filter((s) => s.trend === trend);
export const TEACHING_BAR_SERIES = TEACHING_SERIES.filter((s) => s.bar);
