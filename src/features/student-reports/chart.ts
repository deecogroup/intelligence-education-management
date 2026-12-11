// Chart data of the students report (issue #384, docs/design/report-dashboards.md). Pure: maps the report's figures and the
// dashboard extras to tiles (value, change against the previous period, sparkline), the trend lines of similar size,
// and the ranked breakdowns with their shares. Everything comes from the same grouped rows as the folded tables and the
// export, so tiles, charts and tables cannot differ. No money anywhere.
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import { STUDENT_CHART_SERIES, STUDENT_TILE_SERIES, type StudentReportSeries } from "./series";
import { branchTotals, REASON_ORDER, type BranchTotal, type CourseCount, type HeadcountPoint, type StudentReport, type StudentReportFigures } from "./model";
import type { LeavingReasonKey } from "./params";

/** reports.md section 2: a series whose largest value is below about a fifth of the largest series' largest value does not share the chart. */
export const SIMILAR_MAGNITUDE = 5;

/** The chart series that share the trend: those whose peak is at least a fifth of the highest peak; none when nothing happened. */
export function trendSeries(combined: readonly StudentReportFigures[]): StudentReportSeries[] {
  const peaks = STUDENT_CHART_SERIES.map((s) => Math.max(0, ...combined.map((c) => s.value(c))));
  const top = Math.max(0, ...peaks);
  if (top === 0) return [];
  return STUDENT_CHART_SERIES.filter((_, i) => peaks[i] * SIMILAR_MAGNITUDE >= top);
}

export type FlowTile = { series: StudentReportSeries; value: number; change: PeriodChange; spark: number[] };

/** One tile per flow series (new enrolments, leavers): the period total, its change against the previous period's total and the monthly values. */
export function flowTiles(report: StudentReport, previous: StudentReportFigures): FlowTile[] {
  return STUDENT_TILE_SERIES.map((series) => {
    const value = series.value(report.total);
    return { series, value, change: periodChange(value, series.value(previous)), spark: report.combined.map((c) => series.value(c)) };
  });
}

export type BalanceTile = { value: number; change: PeriodChange; spark: number[] };

/**
 * A balance tile from the headcount points (the first point is the month before the period: the previous period's closing
 * balance): the value at the period's end, its change against that closing balance, and one value per month of the period.
 */
export function balanceTile(points: readonly HeadcountPoint[], pick: (p: HeadcountPoint) => number): BalanceTile {
  const own = points.slice(1);
  const last = own.length > 0 ? pick(own[own.length - 1]) : 0;
  const before = points.length > 0 ? pick(points[0]) : 0;
  return { value: last, change: periodChange(last, before), spark: own.map(pick) };
}

export type ShareRow = { key: LeavingReasonKey; count: number; percent: number | null };

/** Whole percent of `value` in `total`; null when the total is 0. */
export function sharePercent(value: number, total: number): number | null {
  return total > 0 ? Math.round((value * 100) / total) : null;
}

/** Leavers by reason, most first (ties in glossary order), reasons with nobody left out. */
export function reasonRanking(total: StudentReportFigures): ShareRow[] {
  return REASON_ORDER.map((key: LeavingReasonKey, i) => ({ key, i, count: total.leftByReason[key] }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count || a.i - b.i)
    .map((r) => ({ key: r.key, count: r.count, percent: sharePercent(r.count, total.leftCount) }));
}

export type CourseRanking = { top: (CourseCount & { percent: number | null })[]; rest: { count: number; students: number; percent: number | null } | null };

/** New enrolments by course, most first then by name; the first `limit` and the rest as one row. Shares are of the range's new enrolments. */
export function courseRanking(courses: readonly CourseCount[], limit: number): CourseRanking {
  const sorted = [...courses].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "vi") || (a.courseId < b.courseId ? -1 : 1));
  const total = sorted.reduce((n, c) => n + c.count, 0);
  const others = sorted.slice(limit);
  const restCount = others.reduce((n, c) => n + c.count, 0);
  return {
    top: sorted.slice(0, limit).map((c) => ({ ...c, percent: sharePercent(c.count, total) })),
    rest: others.length ? { count: others.length, students: restCount, percent: sharePercent(restCount, total) } : null,
  };
}

/** Branches, most new enrolments first, then most leavers, then by name. */
export function branchRanking(report: StudentReport): (BranchTotal & { percent: number | null })[] {
  const list = branchTotals(report).sort((a, b) => b.newCount - a.newCount || b.leftCount - a.leftCount || a.branchName.localeCompare(b.branchName, "vi") || (a.branchId < b.branchId ? -1 : 1));
  return list.map((b) => ({ ...b, percent: sharePercent(b.newCount, report.total.newCount) }));
}
