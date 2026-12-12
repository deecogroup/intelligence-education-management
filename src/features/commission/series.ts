// Commission overview and statements (issue #325, #389, docs/specs/reports.md sections 6 and 7): the series registry.
// Approved, draft and not-yet-filed commission are separate figures, never added into each other (defaults row 240).
// The trend is a line each of approved, draft (dashed, square markers) and not-yet-filed (dotted, diamond markers): the
// two provisional lines are the markers of what may still change, and a month with only not-yet-filed commission still
// draws something. A salesperson has their own two series: approved
// statements, and the running total of the unfinished month (a single provisional point). Fills are solid; lines
// differ by style and marker, never by pattern. Pure.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { LineStyle, MarkerShape } from "@/components/charts/trend-line";

export type CommissionStage = "approved" | "draft" | "unfiled";
export type OwnSeriesKey = "ownApproved" | "ownRunning";
export type SeriesKey = CommissionStage | OwnSeriesKey;

export type CommissionSeries = {
  /** i18n key under commission.series (`<key>.label`, `<key>.short`). */
  key: SeriesKey;
  color: ChartColor;
  pattern: ChartPattern;
  line: LineStyle;
  marker: MarkerShape;
  /** Drafts and estimates are marked with the word and a dashed line. */
  provisional: boolean;
  /** A line of the monthly trend. */
  chart: boolean;
};

export const TEAM_SERIES: readonly CommissionSeries[] = [
  { key: "approved", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", provisional: false, chart: true },
  { key: "draft", color: "chart-neutral", pattern: "solid", line: "dashed", marker: "square", provisional: true, chart: true },
  { key: "unfiled", color: "chart-neutral", pattern: "solid", line: "dotted", marker: "diamond", provisional: true, chart: true },
];

export const OWN_SERIES: readonly CommissionSeries[] = [
  { key: "ownApproved", color: "chart-1", pattern: "solid", line: "solid", marker: "circle", provisional: false, chart: true },
  { key: "ownRunning", color: "chart-neutral", pattern: "solid", line: "dashed", marker: "square", provisional: true, chart: true },
];

/** The lines of the team's trend chart. */
export const TEAM_CHART_SERIES = TEAM_SERIES.filter((s) => s.chart);
