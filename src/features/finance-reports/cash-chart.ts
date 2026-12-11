// Chart data of the cash collected report (issue #322, ADR 0014). Pure: maps the report rows to one
// value per registry series, per month, per branch and per payment method, plus the figure cards'
// change against the previous period. Every value is summed from the same branch rows the table
// shows, so charts, cards and table cannot differ. No money is formatted here.
import type { PaymentMethod } from "@/db/schema";
import type { CashFigures, CashRow } from "./cash-model";
import { cashQuery } from "./cash-params";
import { CASH_METHODS, type CashDrill, type CashSeries } from "./cash-series";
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

export type MethodShare = {
  method: PaymentMethod;
  amountVnd: number;
  /** Whole percent of cash collected; 0 when nothing was collected. */ percent: number;
};

/** Cash collected by method for the range. Transfers carried between branches are never part of it. */
export function cashMethodSplit(total: CashFigures): MethodShare[] {
  return CASH_METHODS.map((method) => {
    const amountVnd = total.byMethodVnd[method];
    return {
      method,
      amountVnd,
      percent: total.collectedVnd > 0 ? Math.round((amountVnd * 100) / total.collectedVnd) : 0,
    };
  });
}

export type CashCard = {
  series: CashSeries;
  value: number;
  change: PeriodChange;
};

/** One card per registry series: the range total and its change against the previous period's total. */
export function cashCards(series: readonly CashSeries[], total: CashFigures, previous: CashFigures): CashCard[] {
  return series.map((s) => ({
    series: s,
    value: s.value(total),
    change: periodChange(s.value(total), s.value(previous)),
  }));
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

/** A refund series only shares the trend with cash when its largest month is at least a quarter of cash's (reports.md section 4: series of similar size); otherwise it is a tile only. */
export const SIMILAR_SIZE_RATIO = 0.25;
export function refundSharesTrend(collectedByMonth: readonly number[], refundByMonth: readonly number[]): boolean {
  const refund = Math.max(0, ...refundByMonth);
  const cash = Math.max(0, ...collectedByMonth);
  return refund > 0 && cash > 0 && refund >= cash * SIMILAR_SIZE_RATIO;
}

/** The sparkline of a tile: its value for each month of the range, oldest first (the branches' rows summed). */
export function cashSpark(months: readonly string[], rows: readonly CashRow[], series: CashSeries): number[] {
  return cashMonthlyGroups(months, rows, [series]).map((g) => g.values[series.key]);
}

export type CourseShare = {
  courseId: string;
  name: string;
  amountVnd: number;
  paymentCount: number;
};
export type CourseRanking = {
  top: CourseShare[];
  rest: { count: number; amountVnd: number } | null;
};

/** Courses ranked by cash collected, the first `limit` and the rest folded into one row. Ties by name so the order is stable. */
export function cashCourseRanking(courses: readonly CourseShare[], limit: number): CourseRanking {
  const sorted = [...courses].filter((c) => c.amountVnd > 0).sort((a, b) => b.amountVnd - a.amountVnd || a.name.localeCompare(b.name, "vi") || (a.courseId < b.courseId ? -1 : 1));
  const rest = sorted.slice(limit);
  return {
    top: sorted.slice(0, limit),
    rest: rest.length
      ? {
          count: rest.length,
          amountVnd: rest.reduce((n, c) => n + c.amountVnd, 0),
        }
      : null,
  };
}

/** Whole percent of `total`; null when the total is 0 (never a share of nothing). */
export function sharePercent(value: number, total: number): number | null {
  return total > 0 ? Math.round((value * 100) / total) : null;
}
