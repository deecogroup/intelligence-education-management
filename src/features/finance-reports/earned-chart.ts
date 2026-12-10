// Chart data of the earned and outstanding report (issue #323, ADR 0014). Pure: maps the report's trend (one
// total per month end) and rows (per branch and course) to one value per registry series, plus the cards' change
// against the previous month end, the course ranking and the overdue buckets. Every value comes from the same
// grouping as the table (groupEarnedOutstanding), so charts, cards and table cannot differ. Enrolments with no
// price are counted as lines but carry no money: a branch or course with nothing else is left out of the charts
// (listed in the note as not counted), never drawn as zero. No money is formatted here.
import { overdueQuery } from "@/features/follow-ups/params";
import type { EarnedOutstandingGroup, OverdueAgeRow } from "@/modules/records";
import { financeQuery, reportMonths } from "./params";
import { periodChange, type PeriodChange } from "./pay-commission-chart";
import { toggleEarnedHidden, type EarnedSeries, type EarnedSeriesKey } from "./earned-series";

const PAGE = "/staff/reports/earned-outstanding";

type Named = EarnedOutstandingGroup & { branchName: string; courseName: string };
export type EarnedValueGroup = { key: string; values: Record<string, number> };

const zeros = (series: readonly EarnedSeries[]): Record<string, number> => Object.fromEntries(series.map((s) => [s.key, 0]));
/** A group whose every line has no price: nothing to chart. */
const hasPrice = (g: { lineCount: number; noPriceCount: number }) => g.lineCount > g.noPriceCount;

/** One group per month end, in order (oldest first), with the value of each series. */
export function earnedMonthlyGroups(trend: readonly { month: string; total: EarnedOutstandingGroup }[], series: readonly EarnedSeries[]): EarnedValueGroup[] {
  return trend.map((p) => ({ key: p.month, values: Object.fromEntries(series.map((s) => [s.key, s.value(p.total)])) }));
}

export type BranchOption = { id: string; name: string };

/** The branches that have priced enrolments, in the order of the rows, with their rows summed. */
export function earnedBranches(rows: readonly Named[]): BranchOption[] {
  const seen = new Map<string, BranchOption>();
  for (const r of rows) if (hasPrice(r) && !seen.has(r.branchId)) seen.set(r.branchId, { id: r.branchId, name: r.branchName });
  return [...seen.values()];
}

/** One group per branch at the chosen month end, in the order of `branches`. */
export function earnedBranchGroups(branches: readonly BranchOption[], rows: readonly Named[], series: readonly EarnedSeries[]): EarnedValueGroup[] {
  return branches.map((b) => {
    const values = zeros(series);
    for (const r of rows) if (r.branchId === b.id) for (const s of series) values[s.key] += s.value(r);
    return { key: b.id, values };
  });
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

export type EarnedCard = { series: EarnedSeries; value: number; change: PeriodChange };

/** One card per registry series: the chosen month end and its change against the previous month end. */
export function earnedCards(series: readonly EarnedSeries[], total: EarnedOutstandingGroup, previous: EarnedOutstandingGroup): EarnedCard[] {
  return series.map((s) => ({ series: s, value: s.value(total), change: periodChange(s.value(total), s.value(previous)) }));
}

/** `currentMonth` is the tenant's current month: the picker lists the months back from it (reportMonths). */
export type EarnedView = { branchId: string | null; month: string; currentMonth: string; hide: readonly EarnedSeriesKey[] };

/** `?branch=&month=` plus `hide=` and `table=1` when set. */
export function earnedQuery(p: { branchId: string | null; month: string; hide?: readonly EarnedSeriesKey[]; table?: boolean }): string {
  const base = financeQuery({ branchId: p.branchId, month: p.month });
  const extra = [p.hide?.length ? `hide=${p.hide.join(",")}` : "", p.table ? "table=1" : ""].filter(Boolean).join("&");
  return extra ? `${base}${base ? "&" : "?"}${extra}` : base;
}

/** The folded table, opened (`table=1`) and scrolled to: the way to the rows behind a figure. */
export function earnedTableHref(view: EarnedView): string {
  return `${PAGE}${earnedQuery({ branchId: view.branchId, month: view.month, hide: view.hide, table: true })}#earned-data`;
}

/** A trend bar opens that month end; null for a value of 0, the month already shown and a month the picker does not list (the page would swap it for the current month). */
export function earnedMonthHref(month: string, value: number, view: EarnedView): string | null {
  if (value <= 0 || month === view.month || !reportMonths(view.currentMonth).includes(month)) return null;
  return `${PAGE}${earnedQuery({ branchId: view.branchId, month, hide: view.hide })}#earned-trend`;
}

/** A branch bar opens the page for that branch (same month); null for a value of 0. */
export function earnedBranchHref(branchId: string, value: number, view: EarnedView): string | null {
  if (value <= 0) return null;
  return `${PAGE}${earnedQuery({ branchId, month: view.month, hide: view.hide })}`;
}

/** A bucket opens the overdue list filtered to its age (and the branch in view); null when it holds no amount. */
export function overdueBucketHref(row: Pick<OverdueAgeRow, "bucket" | "amountVnd">, branchId: string | null): string | null {
  return row.amountVnd > 0 ? `/staff/tuition/overdue${overdueQuery({ branchId, bucket: row.bucket })}` : null;
}

/** The legend item of `key`: the same page with that series toggled in `hide=`; null when it is the last visible one. */
export function earnedLegendHref(view: EarnedView, key: EarnedSeriesKey): string | null {
  const next = toggleEarnedHidden(view.hide, key);
  return next ? `${PAGE}${earnedQuery({ branchId: view.branchId, month: view.month, hide: next })}` : null;
}
