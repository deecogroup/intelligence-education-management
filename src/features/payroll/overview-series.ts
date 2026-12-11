// Series registry of the payroll charts (issue #326, reworked for the dashboard pattern in #390, docs/specs/reports.md
// section 6). The trend and the branch figures are one measure: the total pay of a period (approved plus draft), drawn
// as solid columns. Drafts are not a second series: a provisional period or row carries the light pattern (and its word)
// on top of the same solid colour, never the series by default.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { BranchPay, PeriodSummary } from "./overview-model";

export type PayrollSeriesKey = "total";

export type PayrollSeries = {
  key: PayrollSeriesKey;
  /** i18n key under payroll.charts.series. */
  i18nKey: "total";
  color: ChartColor;
  pattern: ChartPattern;
  /** The amount (VND) of a period or of a branch's part of it. */
  value: (c: Pick<PeriodSummary | BranchPay, "approvedVnd" | "draftVnd">) => number;
};

export const PAYROLL_SERIES: readonly PayrollSeries[] = [{ key: "total", i18nKey: "total", color: "chart-1", pattern: "solid", value: (c) => c.approvedVnd + c.draftVnd }];
