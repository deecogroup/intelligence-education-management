// Reports > Students (issue #300, #384, ADR 0014 amendments 1 and 2): the series registry. One entry per measure of the
// figures (new, renewal, returning, left); the tiles, the monthly trend, the drill-down kinds and the folded tables follow it.
// Fills are solid; the trend is a `TrendLine`, whose series differ by line style and marker (never by pattern). Only new
// enrolments and leavers are tiles and lines (renewals and returning students stay in the tables and the export). Headcount
// and pauses are balances read at a month end, not figures of the period, so they are tiles outside this registry
// (`chart.ts`).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { LineStyle, MarkerShape } from "@/components/charts/trend-line";
import type { StudentReportKind } from "@/db/schema";
import type { FigureKind, StudentReportFigures } from "./model";

export type StudentReportSeries = {
  /** Also the i18n key (kinds.*, totals.*, tiles.*) and the key of a trend line. */
  kind: FigureKind;
  /** `kind` passed to studentReportListQuery for drill-down. */
  listKind: Exclude<StudentReportKind, "active">;
  color: ChartColor;
  pattern: ChartPattern;
  line: LineStyle;
  marker: MarkerShape;
  value: (f: StudentReportFigures) => number;
  /** A line of the monthly trend (when of similar size to the other). */
  chart: boolean;
  /** A tile with a delta chip and a sparkline. */
  tile: boolean;
  /** Whether a rise is welcome (true), unwelcome (false) or neither (null): the colour of the delta chip. */
  moreIsBetter: boolean | null;
};

export const STUDENT_REPORT_SERIES: readonly StudentReportSeries[] = [
  { kind: "new", listKind: "new", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", value: (f) => f.newCount, chart: true, tile: true, moreIsBetter: true },
  { kind: "renewal", listKind: "renewal", color: "chart-2", pattern: "solid", line: "solid", marker: "circle", value: (f) => f.renewalCount, chart: false, tile: false, moreIsBetter: true },
  { kind: "returning", listKind: "returning", color: "chart-3", pattern: "solid", line: "solid", marker: "circle", value: (f) => f.returningCount, chart: false, tile: false, moreIsBetter: true },
  { kind: "left", listKind: "left", color: "chart-2", pattern: "solid", line: "dashed", marker: "square", value: (f) => f.leftCount, chart: true, tile: true, moreIsBetter: false },
];

export const STUDENT_CHART_SERIES = STUDENT_REPORT_SERIES.filter((s) => s.chart);
export const STUDENT_TILE_SERIES = STUDENT_REPORT_SERIES.filter((s) => s.tile);
