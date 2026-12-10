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

// Figure-card helpers (change against the previous period, compact VND) live in `src/components/charts/figures.ts`.
export { changeText, compactVnd, periodChange } from "@/components/charts/figures";
export type { ChangeText, CompactUnit, PeriodChange } from "@/components/charts/figures";
