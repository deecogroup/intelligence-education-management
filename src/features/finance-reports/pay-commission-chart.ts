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

export type PeriodChange = { current: number; previous: number; change: number; percent: number | null };

/** Current against previous; the percentage is null when the previous figure is 0 (never a percentage of zero). */
export function periodChange(current: number, previous: number): PeriodChange {
  return { current, previous, change: current - previous, percent: previous === 0 ? null : Math.round(((current - previous) * 100) / Math.abs(previous)) };
}

export type ChangeText = { kind: "up" | "down" | "none" | "previousZero"; change: number; percent: number };

/** What the card says: none (equal), previousZero ("Kỳ trước: 0", no percentage) or up/down with absolute values. */
export function changeText(c: PeriodChange): ChangeText {
  if (c.previous === 0) return { kind: "previousZero", change: Math.abs(c.change), percent: 0 };
  if (c.change === 0) return { kind: "none", change: 0, percent: 0 };
  return { kind: c.change > 0 ? "up" : "down", change: Math.abs(c.change), percent: Math.abs(c.percent ?? 0) };
}

export type CompactUnit = "billion" | "million" | "thousand" | "unit";

/** Short form for a bar label: 1.250.000 -> { unit: "million", value: 1.3 }. The full amount stays in the accessible name. */
export function compactVnd(amount: number): { unit: CompactUnit; value: number } {
  const abs = Math.abs(amount);
  const [unit, div]: [CompactUnit, number] = abs >= 1e9 ? ["billion", 1e9] : abs >= 1e6 ? ["million", 1e6] : abs >= 1e3 ? ["thousand", 1e3] : ["unit", 1];
  return { unit, value: Math.round((amount / div) * 10) / 10 };
}
