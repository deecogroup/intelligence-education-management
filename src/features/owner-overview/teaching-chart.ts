// Owner business performance, teaching and parents section (issue #158): chart data. Pure: one value per registry series per month
// and branch, the tiles' two changes, and where every tile, bar and row opens. Values come from the model (and so from the owning
// slices' functions). No text is formatted here.
import { figureChange, type FigureChange } from "./students-chart";
import type { FigureUnit } from "./students-series";
import { lastMonthOf, sameMonthLastYearOf, TEACHING_LIST_PAGE } from "./params";
import { PARENTS_SERIES, type ParentsDrill } from "./parents-series";
import type { OwnerTeachingOverview, TeachingFigures } from "./teaching-model";
import { TEACHING_SERIES, type TeachingDrill, type TeachingSeries } from "./teaching-series";
import { studentReportListQuery } from "@/features/student-reports/params";

export type TeachingView = { branchId: string | null; month: string };

export const teachingFiguresOf = (o: OwnerTeachingOverview, month: string, branchId: string | null): TeachingFigures | undefined => {
  const m = o.months.find((x) => x.month === month);
  return branchId === null ? m?.total : m?.byBranch[branchId];
};

export type TeachingCard<S> = { series: S; value: number | null; provisional: boolean; lastMonth: FigureChange | null; lastYear: FigureChange | null };
type Valued = { unit: FigureUnit; value: (f: TeachingFigures) => number | null };

/** One card per series for the chosen month and scope (`branchId` null = combined): the value and its two changes (counts in percent, rates in points). */
export function teachingCards<S extends Valued>(o: OwnerTeachingOverview, series: readonly S[], branchId: string | null): TeachingCard<S>[] {
  const here = teachingFiguresOf(o, o.month, branchId);
  const last = teachingFiguresOf(o, lastMonthOf(o.month), branchId);
  const year = teachingFiguresOf(o, sameMonthLastYearOf(o.month), branchId);
  const provisional = o.months.find((m) => m.month === o.month)?.provisional ?? false;
  return series.map((s) => {
    const value = here ? s.value(here) : null;
    return { series: s, value, provisional, lastMonth: figureChange(s.unit, value, last ? s.value(last) : null), lastYear: figureChange(s.unit, value, year ? s.value(year) : null) };
  });
}

/** The sparkline of a tile: the figure of the last `count` months up to the chosen month (oldest first); a missing figure is drawn as 0. */
export function teachingSpark(o: OwnerTeachingOverview, value: (f: TeachingFigures) => number | null, branchId: string | null, count = 12): number[] {
  return o.months.slice(-count).map((m) => {
    const f = branchId === null ? m.total : m.byBranch[branchId];
    return (f ? value(f) : null) ?? 0;
  });
}

export type ValueGroup = { key: string; values: Record<string, number> };
const count = (v: number | null) => (v !== null && v > 0 ? v : 0);

/** One group per trend month (the last 12) for the scope: the count of each series. */
export const teachingMonthlyGroups = (o: OwnerTeachingOverview, series: readonly TeachingSeries[], branchId: string | null): ValueGroup[] =>
  o.months.slice(1).map((m) => {
    const f = branchId === null ? m.total : m.byBranch[branchId];
    return { key: m.month, values: Object.fromEntries(series.map((s) => [s.key, f ? count(s.value(f)) : 0])) };
  });

/** The five rates compared across branches (fill, room, attendance, same-day reports, consent): one cfg per bar series. */
export type CompareRate = { key: string; i18nKey: string; section: "teaching" | "parents"; color: TeachingSeries["color"]; pattern: TeachingSeries["pattern"]; value: (f: TeachingFigures) => number | null; drill: TeachingDrill | ParentsDrill };
export const COMPARE_RATE_SERIES: readonly CompareRate[] = [
  ...TEACHING_SERIES.filter((s) => s.compare).map((s): CompareRate => ({ key: s.key, i18nKey: s.i18nKey, section: "teaching", color: s.color, pattern: s.pattern, value: s.value, drill: s.drill })),
  ...PARENTS_SERIES.filter((s) => s.bar).map((s): CompareRate => ({ key: s.key, i18nKey: s.i18nKey, section: "parents", color: s.color, pattern: s.pattern, value: s.value, drill: s.drill })),
];

/** One group per branch for the chosen month, in the order of `o.branches`: each rate (a missing rate is drawn as 0). */
export const teachingBranchGroups = (o: OwnerTeachingOverview): ValueGroup[] =>
  o.branches.map((b) => {
    const f = teachingFiguresOf(o, o.month, b.id);
    return { key: b.id, values: Object.fromEntries(COMPARE_RATE_SERIES.map((s) => [s.key, f ? count(s.value(f)) : 0])) };
  });

export type TeachingListQuery = { kind: "sessions" | "cancelled" | "substituted" | "rooms" | "makeup" | "signins"; month: string; branchId: string | null; report?: "late"; status?: "outstanding" | "expired"; /** `signins` only; page 1 is left out. */ page?: number };

/** `?kind=&month=&branch=` plus `report=late`, `status=` or `page=`; the branch is left out for the combined scope. */
export function teachingListQuery(p: TeachingListQuery): string {
  const s = new URLSearchParams();
  s.set("kind", p.kind);
  s.set("month", p.month);
  if (p.branchId) s.set("branch", p.branchId);
  if (p.kind === "sessions" && p.report) s.set("report", p.report);
  if (p.kind === "makeup" && p.status) s.set("status", p.status);
  if (p.kind === "signins" && p.page && p.page > 1) s.set("page", String(p.page));
  return `?${s.toString()}`;
}

/**
 * Where a teaching or parents figure opens for `month` and `branchId` (null = combined: the branch is left out). null for a value of
 * 0 or none (an empty list is not worth a link) and for a figure with no list.
 */
export function teachingDrillHref(drill: TeachingDrill | ParentsDrill | null, value: number | null, month: string, branchId: string | null): string | null {
  if (!drill || value === null || value <= 0) return null;
  const list = (p: TeachingListQuery) => `${TEACHING_LIST_PAGE}${teachingListQuery(p)}`;
  switch (drill) {
    case "sessions":
      return list({ kind: "sessions", month, branchId });
    case "late":
      return list({ kind: "sessions", month, branchId, report: "late" });
    case "cancelled":
      return list({ kind: "cancelled", month, branchId });
    case "substituted":
      return list({ kind: "substituted", month, branchId });
    case "rooms":
      return list({ kind: "rooms", month, branchId });
    case "makeupOutstanding":
      return list({ kind: "makeup", month, branchId, status: "outstanding" });
    case "makeupExpired":
      return list({ kind: "makeup", month, branchId, status: "expired" });
    case "signIns":
      return list({ kind: "signins", month, branchId });
    case "consent":
      return `/staff/reports/students/list${studentReportListQuery({ kind: "active", month, consent: "missing", branchId, from: month, to: month })}`;
  }
}

