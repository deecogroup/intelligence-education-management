// Owner business performance, students and growth section (issue #157): chart data. Pure: one value per registry series per
// month and branch, the tiles' two changes, and where every tile, bar and row opens. Values come from the model (and so from the
// owning slices' functions). No text is formatted here.
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import type { LeavingReasonKey } from "@/features/student-reports/params";
import { studentReportListQuery } from "@/features/student-reports/params";
import { earnedQuery } from "@/features/finance-reports/earned-chart";
import { leadListQuery } from "@/features/leads/form";
import { dashboardQuery } from "@/features/sales-dashboard/params";
import { renewalListQuery } from "@/features/renewals/params";
import type { GrowthSeries } from "./growth-series";
import { lastMonthOf, sameMonthLastYearOf } from "./params";
import type { OverviewFigures, OwnerStudentsOverview } from "./students-model";
import type { FigureUnit, StudentsDrill, StudentsSeries, StudentsSeriesKey } from "./students-series";

export type StudentsView = { branchId: string | null; month: string; hide: readonly StudentsSeriesKey[] };

export const figuresOf = (o: OwnerStudentsOverview, month: string, branchId: string | null): OverviewFigures | undefined => {
  const m = o.months.find((x) => x.month === month);
  return branchId === null ? m?.total : m?.byBranch[branchId];
};

/** What a chip says: a percent change of a count or amount, or a difference in points or months (rates and averages). */
export type FigureChange =
  | { kind: "percent"; change: PeriodChange }
  | { kind: "delta"; unit: "points" | "months"; diff: number; previous: number | null };

/** null when the current figure does not exist (nothing to compare). Rates and averages are compared on their printed (one decimal) values. */
export function figureChange(unit: FigureUnit, current: number | null, previous: number | null): FigureChange | null {
  if (current === null) return null;
  if (unit === "count" || unit === "vnd") return { kind: "percent", change: periodChange(current, previous ?? 0) };
  const diff = previous === null ? 0 : Math.round((current - previous) * 10) / 10;
  return { kind: "delta", unit: unit === "percent" ? "points" : "months", diff, previous };
}

export type FigureCard<S> = { series: S; value: number | null; provisional: boolean; lastMonth: FigureChange | null; lastYear: FigureChange | null };

type Valued = { unit: FigureUnit; value: (f: OverviewFigures) => number | null };

/** One card per series for the chosen month and scope (`branchId` null = combined): the value and its two changes. */
export function figureCards<S extends Valued>(o: OwnerStudentsOverview, series: readonly S[], branchId: string | null): FigureCard<S>[] {
  const here = figuresOf(o, o.month, branchId);
  const last = figuresOf(o, lastMonthOf(o.month), branchId);
  const year = figuresOf(o, sameMonthLastYearOf(o.month), branchId);
  const provisional = o.months.find((m) => m.month === o.month)?.provisional ?? false;
  return series.map((s) => {
    const value = here ? s.value(here) : null;
    return {
      series: s,
      value,
      provisional,
      lastMonth: figureChange(s.unit, value, last ? s.value(last) : null),
      lastYear: figureChange(s.unit, value, year ? s.value(year) : null),
    };
  });
}

export const studentsCards = (o: OwnerStudentsOverview, series: readonly StudentsSeries[], branchId: string | null) => figureCards(o, series, branchId);
export const growthCards = (o: OwnerStudentsOverview, series: readonly GrowthSeries[], branchId: string | null) => figureCards(o, series, branchId);

/** The sparkline of a tile: the figure of the last `count` months up to the chosen month (oldest first); a missing figure is drawn as 0. */
export function figureSpark(o: OwnerStudentsOverview, value: (f: OverviewFigures) => number | null, branchId: string | null, count = 12): number[] {
  return o.months.slice(-count).map((m) => {
    const f = branchId === null ? m.total : m.byBranch[branchId];
    return (f ? value(f) : null) ?? 0;
  });
}

/** The last 12 months of the trend (the 13th, the oldest, is only the same-month-last-year reference), oldest first. */
export const trendMonths = (o: OwnerStudentsOverview): string[] => o.months.slice(1).map((m) => m.month);

export type ValueGroup = { key: string; values: Record<string, number> };

const count = (v: number | null) => (v !== null && v > 0 ? v : 0);

/** One group per trend month for the combined scope of the request: the count of each series. */
export const monthlyGroups = (o: OwnerStudentsOverview, series: readonly StudentsSeries[], branchId: string | null): ValueGroup[] =>
  o.months.slice(1).map((m) => {
    const f = branchId === null ? m.total : m.byBranch[branchId];
    return { key: m.month, values: Object.fromEntries(series.map((s) => [s.key, f ? count(s.value(f)) : 0])) };
  });

/** One group per branch for the chosen month, in the order of `o.branches`. */
export const branchGroups = (o: OwnerStudentsOverview, series: readonly StudentsSeries[]): ValueGroup[] =>
  o.branches.map((b) => {
    const f = figuresOf(o, o.month, b.id);
    return { key: b.id, values: Object.fromEntries(series.map((s) => [s.key, f ? count(s.value(f)) : 0])) };
  });

const STUDENT_LIST = "/staff/reports/students/list";

/**
 * Where a students figure opens for `month` and `branchId` (null = combined: the branch is left out): the Students report's
 * list, the renewal list, or the earned report. null for a value of 0 or none (an empty list is not worth a link).
 */
export function studentsDrillHref(drill: StudentsDrill, value: number | null, month: string, branchId: string | null, reason?: LeavingReasonKey | null): string | null {
  if (!drill || value === null || value <= 0) return null;
  switch (drill) {
    case "active":
    case "new":
    case "renewal":
    case "returning":
    case "left":
      return `${STUDENT_LIST}${studentReportListQuery({ kind: drill, month, leavingReason: reason ?? null, branchId, from: month, to: month })}`;
    case "renewalRate":
      return `/staff/renewals${renewalListQuery({ status: "all", ended: month, branchId })}`;
    case "earned":
      return `/staff/reports/earned-outstanding${earnedQuery({ branchId, month })}`;
  }
}

/** The leads created in a month (list view), optionally of one source and only the enrolled ones; null for 0 and for "no source" (the list has no such filter). */
export function leadsHref(o: { count: number; month: string; branchId: string | null; sourceId?: string | null; enrolledOnly?: boolean; noSource?: boolean }): string | null {
  if (o.count <= 0 || o.noSource) return null;
  return `/staff/leads${leadListQuery({ view: "list", branchId: o.branchId, sourceId: o.sourceId ?? null, created: o.month, stage: o.enrolledOnly ? "enrolled" : null })}`;
}

/** A branch's sales against target opens that branch's sales dashboard for the month; null when there is nothing to show. */
export const salesHref = (month: string, branchId: string | null, value: number | null): string | null => (value === null || value <= 0 ? null : `/staff/commission/dashboard${dashboardQuery({ month, months: 1, branchId })}`);
