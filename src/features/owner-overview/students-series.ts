// Owner business performance, students section (issue #157): the figure registry. One entry per figure; the tiles, the trend,
// the branch comparison, the drill-downs and the folded table all follow it. Counts and rates only, never money except
// revenue per active student (a finance figure, shown to every reader of the page). The three trend lines differ by line
// style and marker (never colour alone); the branch comparison bars differ by pattern (first solid, later ones patterned).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { LineStyle, MarkerShape } from "@/components/charts/trend-line";
import type { OverviewFigures } from "./students-model";
import { avgStayMonths, renewalRate, revenuePerActive } from "./students-model";

export type StudentsSeriesKey = "active" | "new" | "renewal" | "returning" | "left" | "renewalRate" | "avgStay" | "revenuePerActive";
/** How a figure is written: a count, a percent with one decimal, months with one decimal, or whole đồng. */
export type FigureUnit = "count" | "percent" | "months" | "vnd";
/** Where a figure opens: a students list kind, the renewal list, the earned report, or nowhere. */
export type StudentsDrill = "active" | "new" | "renewal" | "returning" | "left" | "renewalRate" | "earned" | null;

export type StudentsSeries = {
  key: StudentsSeriesKey;
  /** Label key under ownerOverview.students.figures / .kpi. */
  i18nKey: StudentsSeriesKey;
  unit: FigureUnit;
  color: ChartColor;
  pattern: ChartPattern;
  line: LineStyle;
  marker: MarkerShape;
  /** null: the figure does not exist (a rate with a zero denominator). */
  value: (f: OverviewFigures) => number | null;
  /** A tile with a change chip and a sparkline. */
  tile: boolean;
  /** A line of the 12-month trend (`hide=` can hide it). */
  trend: boolean;
  /** A bar of the branch comparison. */
  compare: boolean;
  drill: StudentsDrill;
  /** Whether a rise is welcome (true), unwelcome (false) or neither (null): the colour of the change chip. */
  moreIsBetter: boolean | null;
};

export const STUDENTS_SERIES: readonly StudentsSeries[] = [
  { key: "active", i18nKey: "active", unit: "count", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: (f) => f.active, tile: true, trend: false, compare: false, drill: "active", moreIsBetter: true },
  { key: "new", i18nKey: "new", unit: "count", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: (f) => f.newCount, tile: true, trend: true, compare: true, drill: "new", moreIsBetter: true },
  { key: "renewal", i18nKey: "renewal", unit: "count", color: "chart-2", pattern: "diagonal", line: "dotted", marker: "diamond", value: (f) => f.renewalCount, tile: true, trend: true, compare: true, drill: "renewal", moreIsBetter: true },
  { key: "returning", i18nKey: "returning", unit: "count", color: "chart-5", pattern: "solid", line: "solid", marker: "circle", value: (f) => f.returningCount, tile: false, trend: false, compare: false, drill: "returning", moreIsBetter: true },
  { key: "left", i18nKey: "left", unit: "count", color: "chart-3", pattern: "dots", line: "dashed", marker: "square", value: (f) => f.leftCount, tile: true, trend: true, compare: true, drill: "left", moreIsBetter: false },
  { key: "renewalRate", i18nKey: "renewalRate", unit: "percent", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: renewalRate, tile: true, trend: false, compare: false, drill: "renewalRate", moreIsBetter: true },
  { key: "avgStay", i18nKey: "avgStay", unit: "months", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: avgStayMonths, tile: true, trend: false, compare: false, drill: "left", moreIsBetter: true },
  { key: "revenuePerActive", i18nKey: "revenuePerActive", unit: "vnd", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: revenuePerActive, tile: true, trend: false, compare: false, drill: "earned", moreIsBetter: true },
];

export const STUDENTS_TILE_SERIES = STUDENTS_SERIES.filter((s) => s.tile);
export const STUDENTS_TREND_SERIES = STUDENTS_SERIES.filter((s) => s.trend);
export const STUDENTS_COMPARE_SERIES = STUDENTS_SERIES.filter((s) => s.compare);

const TREND_KEYS = STUDENTS_TREND_SERIES.map((s) => s.key);

/** `hide=` against the trend lines: unknown values dropped; the trend never loses its last visible line. */
export function parseStudentsHidden(raw: string | string[] | undefined): StudentsSeriesKey[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = TREND_KEYS.filter((k) => wanted.has(k));
  return hidden.length >= TREND_KEYS.length ? hidden.slice(0, TREND_KEYS.length - 1) : hidden;
}

export const studentsVisible = (series: readonly StudentsSeries[], hidden: readonly StudentsSeriesKey[]): StudentsSeries[] => series.filter((s) => !hidden.includes(s.key));
