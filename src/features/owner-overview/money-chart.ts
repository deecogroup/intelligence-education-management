// Owner business performance, money section (issue #156, ADR 0014): chart data. Pure: maps the overview model
// to one value per registry series per month and per branch, the figure cards' two changes, and where every
// card, bar and bucket opens. Values come from the model (and so from slice A's own functions); negative values
// are never drawn. No money is formatted here.
import { earnedQuery, overdueBucketHref } from "@/features/finance-reports/earned-chart";
import { cashDrillHref } from "@/features/finance-reports/cash-chart";
import { cashQuery } from "@/features/finance-reports/cash-params";
import { overdueQuery } from "@/features/follow-ups/params";
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import type { OverdueAgeRow } from "@/modules/records";
import type { MoneyFigures, OwnerMoneyOverview } from "./money-model";
import { lastMonthOf, sameMonthLastYearOf } from "./money-params";
import type { MoneyDrill, MoneySeries, MoneySeriesKey } from "./money-series";

export type MoneyValueGroup = { key: string; values: Record<string, number> };

/** A figure that is drawn: negative values (a rounding artefact or a refund larger than the cash of a month) are drawn as 0 length. */
export const drawn = (n: number): number => (n > 0 ? n : 0);

const figuresOf = (o: OwnerMoneyOverview, month: string, branchId: string | null): MoneyFigures | undefined => {
  const m = o.months.find((x) => x.month === month);
  return branchId === null ? m?.total : m?.byBranch[branchId];
};

/** The bar values of a scope in a month, one per month-figure series (never negative). A missing month is zeros. */
export function seriesValues(series: readonly MoneySeries[], f: MoneyFigures | undefined): Record<string, number> {
  return Object.fromEntries(series.filter((s) => s.value).map((s) => [s.key, f ? drawn(s.value!(f)) : 0]));
}

/** The last 12 months of the trend (the 13th, the oldest, is only the same-month-last-year reference), oldest first. */
export const trendMonths = (o: OwnerMoneyOverview): string[] => o.months.slice(1).map((m) => m.month);

/** One group per trend month, in order, for the combined scope of the request. */
export function moneyMonthlyGroups(o: OwnerMoneyOverview, series: readonly MoneySeries[]): MoneyValueGroup[] {
  return o.months.slice(1).map((m) => ({ key: m.month, values: seriesValues(series, m.total) }));
}

/** One group per branch for the chosen month, in the order of `o.branches`. */
export function moneyBranchGroups(o: OwnerMoneyOverview, series: readonly MoneySeries[]): MoneyValueGroup[] {
  return o.branches.map((b) => ({ key: b.id, values: seriesValues(series, figuresOf(o, o.month, b.id)) }));
}

export type MoneyChange = { label: "lastMonth" | "lastYear"; month: string; change: PeriodChange };
export type MoneyCard = { series: MoneySeries; value: number; provisional: boolean; changes: MoneyChange[] };

/**
 * One card per registry series for the chosen month and scope (`branchId` null = combined): the value, the change against
 * last month and against the same month last year. Overdue is today's total and has no change and is never provisional.
 */
export function moneyCards(o: OwnerMoneyOverview, series: readonly MoneySeries[], branchId: string | null): MoneyCard[] {
  const here = figuresOf(o, o.month, branchId);
  const last = figuresOf(o, lastMonthOf(o.month), branchId);
  const year = figuresOf(o, sameMonthLastYearOf(o.month), branchId);
  const provisional = o.months.find((m) => m.month === o.month)?.provisional ?? false;
  const overdue = branchId === null ? o.overdue.total : o.overdue.byBranch[branchId];
  return series.map((s) => {
    if (!s.value) return { series: s, value: overdue?.total.amountVnd ?? 0, provisional: false, changes: [] };
    const value = here ? s.value(here) : 0;
    return {
      series: s,
      value,
      provisional,
      changes: [
        { label: "lastMonth", month: lastMonthOf(o.month), change: periodChange(value, last ? s.value(last) : 0) },
        { label: "lastYear", month: sameMonthLastYearOf(o.month), change: periodChange(value, year ? s.value(year) : 0) },
      ],
    };
  });
}

/**
 * Where a card or bar opens: the report behind the figure for `month` and `branchId` (null = combined: the branch is left out).
 * null for a value of 0 (an empty list is not worth a link) and for the discount (no list exists yet: plain text, never a dead link).
 * An as-of-today figure (overdue) ignores `month`.
 */
export function moneyDrillHref(drill: MoneyDrill, value: number, month: string, branchId: string | null): string | null {
  if (!drill || value <= 0) return null;
  switch (drill) {
    case "earned":
      return `/staff/reports/earned-outstanding${earnedQuery({ branchId, month })}`;
    case "collected":
      return `/staff/reports/cash-collected${cashQuery({ branchId, from: month, to: month })}`;
    case "refunds":
      return cashDrillHref("refunds", value, { from: month, to: month }, month, branchId);
    case "overdue":
      return `/staff/tuition/overdue${overdueQuery({ branchId })}`;
  }
}

/** A bucket of the overdue chart opens the overdue list filtered to its age (and the branch); null when it holds no amount. */
export const overdueBucketLink = (row: Pick<OverdueAgeRow, "bucket" | "amountVnd">, branchId: string | null): string | null => overdueBucketHref(row, branchId);

export type MoneyView = { branchId: string | null; month: string; hide: readonly MoneySeriesKey[] };


/** Whether a rise of a figure is good news (cash, revenue), bad news (outstanding, refunds) or no judgement (null); drives the colour of a change chip (`deltaTone`). */
export const MONEY_MORE_IS_BETTER: Record<MoneySeriesKey, boolean | null> = {
  earned: true,
  collected: true,
  receivedNotEarned: null,
  outstanding: false,
  refund: false,
  discount: null,
  overdue: false,
};

/** The sparkline of a tile: the figure of the last `count` months up to the chosen month (oldest first) for the scope; none for the overdue figure (as of today). */
export function moneySpark(o: OwnerMoneyOverview, series: MoneySeries, branchId: string | null, count = 6): number[] {
  if (!series.value) return [];
  return o.months.slice(-count).map((m) => {
    const f = branchId === null ? m.total : m.byBranch[branchId];
    return f ? series.value!(f) : 0;
  });
}
