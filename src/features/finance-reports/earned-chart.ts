// Chart data of the earned and outstanding report (issue #323, ADR 0014). Pure: maps the report's trend (one
// total per month end) and rows (per branch and course) to one value per registry series, plus the tiles' change
// against the previous month end, the course and branch rankings with their shares and the overdue buckets. Every value comes from the same
// grouping as the table (groupEarnedOutstanding), so charts, cards and table cannot differ. Enrolments with no
// price are counted as lines but carry no money: a branch or course with nothing else is left out of the charts
// (listed in the note as not counted), never drawn as zero. No money is formatted here.
import { overdueQuery } from "@/features/follow-ups/params";
import type { EarnedOutstandingGroup, OverdueAgeRow } from "@/modules/records";
import { financeQuery, reportMonths } from "./params";
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import type { EarnedSeries } from "./earned-series";

const PAGE = "/staff/reports/earned-outstanding";

type Named = EarnedOutstandingGroup & { branchName: string; courseName: string };
export type EarnedValueGroup = { key: string; values: Record<string, number> };

/** A group whose every line has no price: nothing to chart. */
const hasPrice = (g: { lineCount: number; noPriceCount: number }) => g.lineCount > g.noPriceCount;

/** One group per month end, in order (oldest first), with the value of each series. */
export function earnedMonthlyGroups(trend: readonly { month: string; total: EarnedOutstandingGroup }[], series: readonly EarnedSeries[]): EarnedValueGroup[] {
  return trend.map((p) => ({ key: p.month, values: Object.fromEntries(series.map((s) => [s.key, s.value(p.total)])) }));
}

export type BranchRank = { branchId: string; name: string; earnedInPeriodVnd: number; outstandingVnd: number };

/**
 * Branches of the chosen month end, best earned in the month first, then the larger outstanding, then the name. Branches
 * whose enrolments all have no price are left out (not charted as zero). Sums come from the same rows as the table.
 */
export function earnedBranchRanking(rows: readonly Named[]): BranchRank[] {
  const byBranch = new Map<string, BranchRank>();
  for (const r of rows) {
    if (!hasPrice(r)) continue;
    const b = byBranch.get(r.branchId) ?? { branchId: r.branchId, name: r.branchName, earnedInPeriodVnd: 0, outstandingVnd: 0 };
    b.earnedInPeriodVnd += r.earnedInPeriodVnd;
    b.outstandingVnd += r.outstandingVnd;
    byBranch.set(r.branchId, b);
  }
  return [...byBranch.values()].sort((a, b) => b.earnedInPeriodVnd - a.earnedInPeriodVnd || b.outstandingVnd - a.outstandingVnd || a.name.localeCompare(b.name, "vi") || (a.branchId < b.branchId ? -1 : 1));
}

/** Share of `value` in `total` as a whole percent; null when the total is 0 (never a percentage of zero). */
export function sharePercent(value: number, total: number): number | null {
  return total > 0 ? Math.round((value * 100) / total) : null;
}

export type CourseRank = { courseId: string; name: string; earnedInPeriodVnd: number; outstandingVnd: number };
export type CourseRanking = { top: CourseRank[]; rest: { count: number; earnedInPeriodVnd: number; outstandingVnd: number } | null };

/**
 * Courses of the chosen month end (branches summed), best earned in the month first, then the larger
 * outstanding, then the name; the first `limit` and the rest as one row. Courses with no priced
 * enrolment are left out (the note lists them as not counted).
 */
export function earnedCourseRanking(rows: readonly Named[], limit: number): CourseRanking {
  const byCourse = new Map<string, CourseRank>();
  for (const r of rows) {
    if (!hasPrice(r)) continue;
    const c = byCourse.get(r.courseId) ?? { courseId: r.courseId, name: r.courseName, earnedInPeriodVnd: 0, outstandingVnd: 0 };
    c.earnedInPeriodVnd += r.earnedInPeriodVnd;
    c.outstandingVnd += r.outstandingVnd;
    byCourse.set(r.courseId, c);
  }
  const sorted = [...byCourse.values()].sort((a, b) => b.earnedInPeriodVnd - a.earnedInPeriodVnd || b.outstandingVnd - a.outstandingVnd || a.name.localeCompare(b.name, "vi") || (a.courseId < b.courseId ? -1 : 1));
  const top = sorted.slice(0, limit);
  const others = sorted.slice(limit);
  return {
    top,
    rest: others.length ? { count: others.length, earnedInPeriodVnd: others.reduce((n, c) => n + c.earnedInPeriodVnd, 0), outstandingVnd: others.reduce((n, c) => n + c.outstandingVnd, 0) } : null,
  };
}

export type EarnedTile = { series: EarnedSeries; value: number; change: PeriodChange | null; spark: number[] };

/**
 * One tile per registry series: the chosen month end, its change against the previous month end (null when the trend
 * has no previous month) and the value at each of the trend's month ends, oldest first, for the sparkline.
 */
export function earnedTiles(series: readonly EarnedSeries[], trend: readonly { month: string; total: EarnedOutstandingGroup }[]): EarnedTile[] {
  const last = trend[trend.length - 1]?.total;
  const previous = trend.length > 1 ? trend[trend.length - 2].total : null;
  return series.map((s) => ({
    series: s,
    value: last ? s.value(last) : 0,
    change: last && previous ? periodChange(s.value(last), s.value(previous)) : null,
    spark: trend.map((p) => s.value(p.total)),
  }));
}

/** `currentMonth` is the tenant's current month: the picker lists the months back from it (reportMonths). */
export type EarnedView = { branchId: string | null; month: string; currentMonth: string };

/** `?branch=&month=` plus `table=1` when set. */
export function earnedQuery(p: { branchId: string | null; month: string; table?: boolean }): string {
  const base = financeQuery({ branchId: p.branchId, month: p.month });
  return p.table ? `${base}${base ? "&" : "?"}table=1` : base;
}

/** The folded table, opened (`table=1`) and scrolled to: the way to the rows behind a figure. */
export function earnedTableHref(view: EarnedView): string {
  return `${PAGE}${earnedQuery({ branchId: view.branchId, month: view.month, table: true })}#earned-data`;
}

/** A trend bar opens that month end; null for a value of 0, the month already shown and a month the picker does not list (the page would swap it for the current month). */
export function earnedMonthHref(month: string, value: number, view: EarnedView): string | null {
  if (value <= 0 || month === view.month || !reportMonths(view.currentMonth).includes(month)) return null;
  return `${PAGE}${earnedQuery({ branchId: view.branchId, month })}#earned-trend`;
}

/** A branch bar opens the page for that branch (same month); null for a value of 0. */
export function earnedBranchHref(branchId: string, value: number, view: EarnedView): string | null {
  if (value <= 0) return null;
  return `${PAGE}${earnedQuery({ branchId, month: view.month })}`;
}

/** A bucket opens the overdue list filtered to its age (and the branch in view); null when it holds no amount. */
export function overdueBucketHref(row: Pick<OverdueAgeRow, "bucket" | "amountVnd">, branchId: string | null): string | null {
  return row.amountVnd > 0 ? `/staff/tuition/overdue${overdueQuery({ branchId, bucket: row.bucket })}` : null;
}
