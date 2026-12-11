// Pay and commission report (issue #170/#328, docs/specs/reports.md section 6): the series registry.
// One entry per measure of a section; the figure cards, the charts, the legend and the folded table
// order follow it. Approved, draft and not-yet-filed amounts are separate series, never added into
// each other (defaults row 240); draft and not-yet-filed are told apart from approved by word, and by the light
// pattern (never the heavy ones) wherever they are drawn. Fills are solid (docs/design/report-dashboards.md section 4).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { LineStyle, MarkerShape } from "@/components/charts/trend-line";
import type { CommissionCell, PayCell } from "./pay-commission-model";

export type ReportSection = "pay" | "commission";
export type SeriesKey = "pay-approved" | "pay-draft" | "commission-approved" | "commission-draft" | "commission-unfiled";
/** What a bar or card opens: the payroll periods of the month, the statements of the month, or the month's commission lines (not on a statement yet). */
export type DrillKind = "payroll-periods" | "commission-statements" | "commission-lines" | null;

export type FinanceSeries<C> = {
  key: SeriesKey;
  section: ReportSection;
  /** i18n key under payCommissionReport.charts.series (`<i18nKey>.label`, `<i18nKey>.short`). */
  i18nKey: "payApproved" | "payDraft" | "commissionApproved" | "commissionDraft" | "commissionUnfiled";
  color: ChartColor;
  pattern: ChartPattern;
  /** The amount (VND) from a report cell. */
  value: (c: C) => number;
  /** Provisional amounts are drafts or estimates: they carry a pattern and the word. */
  provisional: boolean;
  drill: DrillKind;
};

export const PAY_SERIES: readonly FinanceSeries<PayCell>[] = [
  { key: "pay-approved", section: "pay", i18nKey: "payApproved", color: "chart-1", pattern: "solid", value: (c) => c.approvedVnd, provisional: false, drill: "payroll-periods" },
  { key: "pay-draft", section: "pay", i18nKey: "payDraft", color: "chart-neutral", pattern: "light", value: (c) => c.draftVnd, provisional: true, drill: "payroll-periods" },
];

export const COMMISSION_SERIES: readonly FinanceSeries<CommissionCell>[] = [
  { key: "commission-approved", section: "commission", i18nKey: "commissionApproved", color: "chart-1", pattern: "solid", value: (c) => c.approvedVnd, provisional: false, drill: "commission-statements" },
  { key: "commission-draft", section: "commission", i18nKey: "commissionDraft", color: "chart-neutral", pattern: "light", value: (c) => c.draftVnd, provisional: true, drill: "commission-statements" },
  { key: "commission-unfiled", section: "commission", i18nKey: "commissionUnfiled", color: "chart-neutral", pattern: "light", value: (c) => c.unfiledVnd, provisional: true, drill: "commission-lines" },
];

/**
 * The lines of the trend panel (a `TrendLine`, issue #387): approved pay and approved commission, two measures of one unit.
 * Series differ by line style and marker, never by pattern; both are solid. Drafts and not-yet-filed amounts are tiles and
 * the hollow marker of a provisional month, never a line (and never added into these).
 */
export type TrendSeries = {
  key: "pay-approved" | "commission-approved";
  section: ReportSection;
  /** i18n key under payCommissionReport.trend.series. */
  i18nKey: "pay" | "commission";
  color: ChartColor;
  pattern: ChartPattern;
  line: LineStyle;
  marker: MarkerShape;
};

export const TREND_SERIES: readonly TrendSeries[] = [
  { key: "pay-approved", section: "pay", i18nKey: "pay", color: "chart-1", pattern: "solid", line: "solid", marker: "circle" },
  { key: "commission-approved", section: "commission", i18nKey: "commission", color: "chart-3", pattern: "solid", line: "dashed", marker: "square" },
];
