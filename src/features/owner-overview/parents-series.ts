// Owner business performance, parents section (issue #158): the figure registry (portal sign-ins and consent recorded). Counts and
// rates only. Families linked to Zalo joins as one more entry once #137 has merged (no data exists before).
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import { consentRate, type TeachingFigures } from "./teaching-model";
import type { FigureUnit } from "./students-series";

export type ParentsSeriesKey = "portalSignIns" | "consentRate";
export type ParentsDrill = "consent" | null;

export type ParentsSeries = {
  key: ParentsSeriesKey;
  i18nKey: ParentsSeriesKey;
  unit: Extract<FigureUnit, "count" | "percent">;
  color: ChartColor;
  pattern: ChartPattern;
  value: (f: TeachingFigures) => number | null;
  /** Portal sign-ins have no list (no list of portal accounts exists): plain text, never a dead link. */
  drill: ParentsDrill;
  moreIsBetter: boolean | null;
  /** A progress bar (a rate with its counts printed). */
  bar: boolean;
};

export const PARENTS_SERIES: readonly ParentsSeries[] = [
  { key: "portalSignIns", i18nKey: "portalSignIns", unit: "count", color: "chart-1", pattern: "solid", value: (f) => f.portalAccounts, drill: null, moreIsBetter: true, bar: false },
  { key: "consentRate", i18nKey: "consentRate", unit: "percent", color: "chart-5", pattern: "vertical", value: consentRate, drill: "consent", moreIsBetter: true, bar: true },
];
