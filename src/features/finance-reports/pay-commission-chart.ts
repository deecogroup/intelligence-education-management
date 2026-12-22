// Chart data of the pay and commission report (issue #170/#328, ADR 0014). Pure: maps the report model
// to one value per registry series, per month and per branch, and the change against the previous
// period. Series stay apart (defaults row 240): a chart never stacks or adds approved to provisional.
// No money is formatted here.
import { addMonths, monthsBetween } from "./cash-params";

type RowOf<C> = { branchId: string; month: string } & C;
type Section<C> = { rows: RowOf<C>[]; byMonth: Record<string, C> };
type Measure<C> = { key: string; value: (c: C) => number };

/** One group of a chart: the amount per series key. */
export type ValueGroup = { key: string; values: Record<string, number> };

const valuesOf = <C>(series: readonly Measure<C>[], cell: C): Record<string, number> => Object.fromEntries(series.map((s) => [s.key, s.value(cell)]));
const zeros = <C>(series: readonly Measure<C>[]): Record<string, number> => Object.fromEntries(series.map((s) => [s.key, 0]));

/** One group per month of the range, in order; a month without a cell is zeros. */
export function monthlyGroups<C>(months: string[], section: Section<C>, series: readonly Measure<C>[]): ValueGroup[] {
  return months.map((m) => {
    const cell = section.byMonth[m];
    return { key: m, values: cell ? valuesOf(series, cell) : zeros(series) };
  });
}

/** One group per branch (the whole range), in the order of `branches`; only the given branches. */
export function branchGroups<C>(branches: readonly { id: string }[], section: Section<C>, series: readonly Measure<C>[]): ValueGroup[] {
  return branches.map((b) => {
    const values = zeros(series);
    for (const r of section.rows) {
      if (r.branchId !== b.id) continue;
      for (const s of series) values[s.key] += s.value(r);
    }
    return { key: b.id, values };
  });
}

/** The same number of months just before `from` (the "previous period" of a range). */
export function previousMonthRange(from: string, to: string): { from: string; to: string } {
  const n = monthsBetween(from, to).length;
  return { from: addMonths(from, -n), to: addMonths(from, -1) };
}

/** One measure is "of similar size" to another when it is at least this fraction of it (docs/specs/reports.md section 2). */
export const SIMILAR_MAGNITUDE = 1 / 5;

/**
 * The sections drawn as lines of the trend: both approved totals when they are of similar size, otherwise only the larger
 * (the smaller is tile-only, report-dashboards.md section 4). Without commission (HR) only pay. The inputs are each series'
 * largest monthly approved amount (reports.md section 2), never totals and never drafts.
 */
export function trendSections(payApprovedPeakVnd: number, commissionApprovedPeakVnd: number | null): ("pay" | "commission")[] {
  if (commissionApprovedPeakVnd === null) return ["pay"];
  const big = Math.max(payApprovedPeakVnd, commissionApprovedPeakVnd);
  const small = Math.min(payApprovedPeakVnd, commissionApprovedPeakVnd);
  if (big === 0 || small >= big * SIMILAR_MAGNITUDE) return ["pay", "commission"];
  return [payApprovedPeakVnd >= commissionApprovedPeakVnd ? "pay" : "commission"];
}

export type RankedBranch = { id: string; name: string; value: number };

/** Branches by value, largest first (ties by name, then id, so the order is stable), cut to `limit` with the rest summed up. */
export function rankBranches(branches: readonly { id: string; name: string }[], values: ReadonlyMap<string, number>, limit: number): { top: RankedBranch[]; rest: { count: number; value: number } | null; total: number; anyNegative: boolean } {
  const all = branches.map((b) => ({ ...b, value: values.get(b.id) ?? 0 })).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "vi") || (a.id < b.id ? -1 : 1));
  const top = all.slice(0, limit);
  const rest = all.slice(limit);
  return { top, rest: rest.length ? { count: rest.length, value: rest.reduce((n, b) => n + b.value, 0) } : null, total: all.reduce((n, b) => n + b.value, 0), anyNegative: all.some((b) => b.value < 0) };
}

/** Share of a part in a total as a whole percent; null when the total is 0. */
export function sharePercent(part: number, total: number): number | null {
  return total > 0 ? Math.round((part / total) * 100) : null;
}

/**
 * Share shown next to a branch or a person: null (no share) when any value of the panel is negative, because then a share can
 * pass 100%; otherwise as `sharePercent`. Same rule as the per-person panels (pay-commission-people-model.ts).
 */
export function panelShare(part: number, total: number, anyNegative: boolean): number | null {
  return anyNegative ? null : sharePercent(part, total);
}

/** A provisional (draft or unfiled) amount is shown whenever it is not zero, so a negative one is not hidden. */
export const hasProvisional = (vnd: number): boolean => vnd !== 0;

// Figure-card helpers (change against the previous period, compact VND) live in `src/components/charts/figures.ts`.
export { changeText, compactVnd, periodChange } from "@/components/charts/figures";
export type { ChangeText, CompactUnit, PeriodChange } from "@/components/charts/figures";
