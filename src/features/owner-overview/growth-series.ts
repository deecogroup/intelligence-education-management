// Owner business performance, growth section (issue #157): the figure registry (leads, conversion, sales against target).
// Counts, rates and progress only: no commission amount, rate or person is ever part of a growth figure.
import type { OverviewFigures } from "./students-model";
import { conversionRate, salesProgress } from "./students-model";

export type GrowthSeriesKey = "leads" | "conversion" | "salesProgress";
export type GrowthDrill = "leads" | "conversion" | "sales" | null;

export type GrowthSeries = {
  key: GrowthSeriesKey;
  i18nKey: GrowthSeriesKey;
  unit: "count" | "percent";
  /** null: no figure (a rate with a zero denominator, or no target set). */
  value: (f: OverviewFigures) => number | null;
  drill: GrowthDrill;
  moreIsBetter: boolean | null;
};

export const GROWTH_SERIES: readonly GrowthSeries[] = [
  { key: "leads", i18nKey: "leads", unit: "count", value: (f) => f.leads, drill: "leads", moreIsBetter: true },
  { key: "conversion", i18nKey: "conversion", unit: "percent", value: conversionRate, drill: "conversion", moreIsBetter: true },
  { key: "salesProgress", i18nKey: "salesProgress", unit: "percent", value: salesProgress, drill: "sales", moreIsBetter: true },
];
