// Chart data of the cash collected report (issue #322, ADR 0014). Pure: maps the report rows to one
// value per registry series, per month, per branch and per payment method, plus the figure cards'
// change against the previous period. Every value is summed from the same branch rows the table
// shows, so charts, cards and table cannot differ. No money is formatted here.
import type { PaymentMethod } from "@/db/schema";
import type { CashFigures, CashRow } from "./cash-model";
import { cashQuery } from "./cash-params";
import { CASH_METHODS, toggleCashHidden, type CashDrill, type CashSeries, type CashSeriesKey } from "./cash-series";
import { periodChange, type PeriodChange } from "./pay-commission-chart";

export type CashValueGroup = { key: string; values: Record<string, number> };

const zeros = (series: readonly CashSeries[]): Record<string, number> => Object.fromEntries(series.map((s) => [s.key, 0]));
const branchRows = (rows: readonly CashRow[]) => rows.filter((r) => r.branchId !== null);

/** One group per month of the range, in order: the branches' rows summed; a month without rows is zeros. */
export function cashMonthlyGroups(months: readonly string[], rows: readonly CashRow[], series: readonly CashSeries[]): CashValueGroup[] {
  const own = branchRows(rows);
  return months.map((m) => {
    const values = zeros(series);
    for (const r of own) if (r.month === m) for (const s of series) values[s.key] += s.value(r);
    return { key: m, values };
  });
}

/** One group per branch (the whole range), in the order of `branches`. */
export function cashBranchGroups(branches: readonly { id: string }[], rows: readonly CashRow[], series: readonly CashSeries[]): CashValueGroup[] {
  const own = branchRows(rows);
  return branches.map((b) => {
    const values = zeros(series);
    for (const r of own) if (r.branchId === b.id) for (const s of series) values[s.key] += s.value(r);
    return { key: b.id, values };
  });
}

export type MethodShare = { method: PaymentMethod; amountVnd: number; /** Whole percent of cash collected; 0 when nothing was collected. */ percent: number };

/** Cash collected by method for the range. Transfers carried between branches are never part of it. */
export function cashMethodSplit(total: CashFigures): MethodShare[] {
  return CASH_METHODS.map((method) => {
    const amountVnd = total.byMethodVnd[method];
    return { method, amountVnd, percent: total.collectedVnd > 0 ? Math.round((amountVnd * 100) / total.collectedVnd) : 0 };
  });
}

export type CashCard = { series: CashSeries; value: number; change: PeriodChange };

/** One card per registry series: the range total and its change against the previous period's total. */
export function cashCards(series: readonly CashSeries[], total: CashFigures, previous: CashFigures): CashCard[] {
  return series.map((s) => ({ series: s, value: s.value(total), change: periodChange(s.value(total), s.value(previous)) }));
}

const PAGE = "/staff/reports/cash-collected";

/**
 * Where a bar or card opens: the page for `month` (or the whole `view` range when null) and `branchId`, at
 * the anchor of its list. null when the figure has no list behind it (drill null) or its value is 0
 * (an empty list is not worth a link).
 */
export function cashDrillHref(drill: CashDrill, value: number, view: { from: string; to: string }, month: string | null, branchId: string | null): string | null {
  if (!drill || value <= 0) return null;
  return `${PAGE}${cashQuery({ branchId, from: month ?? view.from, to: month ?? view.to })}#cash-detail-${drill}`;
}

/** The legend item of `key`: the same page with that series toggled in `hide=`; null when it is the last visible one. */
export function cashLegendHref(view: { branchId: string | null; from: string; to: string; hide: readonly CashSeriesKey[] }, key: CashSeriesKey): string | null {
  const next = toggleCashHidden(view.hide, key);
  if (!next) return null;
  const q = cashQuery({ branchId: view.branchId, from: view.from, to: view.to });
  return `${PAGE}${q}${next.length ? `${q ? "&" : "?"}hide=${next.join(",")}` : ""}`;
}
