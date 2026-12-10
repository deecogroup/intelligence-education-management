// Chart data of the payroll screens (issue #326): one value per registry series, per period (the trend) and per branch.
// Pure; series stay apart (approved and draft are never stacked or added). No money is formatted here.
import type { PeriodSummary } from "./overview-model";
import type { PayrollSeries } from "./overview-series";

/** The trend shows this many periods (AC1: the last six). */
export const TREND_PERIODS = 6;

/** One group of a chart: the amount per series key. */
export type ValueGroup = { key: string; values: Record<string, number> };

const valuesOf = (series: readonly PayrollSeries[], cell: Parameters<PayrollSeries["value"]>[0]): Record<string, number> => Object.fromEntries(series.map((s) => [s.key, s.value(cell)]));

/** The periods oldest first (the order of a trend), at most `limit` of the newest; one group each. */
export function trendGroups(newestFirst: readonly PeriodSummary[], series: readonly PayrollSeries[], limit = TREND_PERIODS): { period: PeriodSummary; group: ValueGroup }[] {
  return newestFirst
    .slice(0, limit)
    .reverse()
    .map((period) => ({ period, group: { key: period.id, values: valuesOf(series, period) } }));
}

/** One group per branch of the period (only the branches the caller reads, which is all the summary holds). */
export function branchGroups(period: PeriodSummary, series: readonly PayrollSeries[]): ValueGroup[] {
  return period.branches.map((b) => ({ key: b.branchId, values: valuesOf(series, b) }));
}
