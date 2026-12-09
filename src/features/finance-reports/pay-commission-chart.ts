// Chart data of the pay and commission report (issue #170, ADR 0014). Pure: maps the report model to
// approved / provisional ("Tạm tính") pairs per month and per branch. The two figures stay apart
// (defaults row 240): a chart never stacks or adds them. No money is formatted here.
import type { CommissionCell, PayCell } from "./pay-commission-model";

export type AmountPair = { key: string; approvedVnd: number; provisionalVnd: number };
type RowOf<C> = { branchId: string; month: string } & C;
type Section<C> = { rows: RowOf<C>[]; byMonth: Record<string, C>; total: C };

/** Pay: the provisional amount is the draft statements' amount (unpriced lines are not in it). */
export const payPair = (key: string, c: PayCell): AmountPair => ({ key, approvedVnd: c.approvedVnd, provisionalVnd: c.draftVnd });
/** Commission: provisional = draft statements + commission not yet on a statement. */
export const commissionPair = (key: string, c: CommissionCell): AmountPair => ({ key, approvedVnd: c.approvedVnd, provisionalVnd: c.provisionalVnd });

/** One pair per month of the range, in order. */
export function monthlyPairs<C>(months: string[], section: Section<C>, pair: (key: string, c: C) => AmountPair): AmountPair[] {
  return months.map((m) => {
    const cell = section.byMonth[m];
    return cell ? pair(m, cell) : { key: m, approvedVnd: 0, provisionalVnd: 0 };
  });
}

/** One pair per branch (the whole range), in the order of `branches`. */
export function branchPairs<C>(branches: { id: string }[], section: Section<C>, pair: (key: string, c: C) => AmountPair): AmountPair[] {
  return branches.map((b) => {
    let approvedVnd = 0;
    let provisionalVnd = 0;
    for (const r of section.rows) {
      if (r.branchId !== b.id) continue;
      const p = pair(b.id, r);
      approvedVnd += p.approvedVnd;
      provisionalVnd += p.provisionalVnd;
    }
    return { key: b.id, approvedVnd, provisionalVnd };
  });
}

export type CompactUnit = "billion" | "million" | "thousand" | "unit";

/** Short form for a bar label: 1.250.000 -> { unit: "million", value: 1.3 }. The full amount stays in the accessible name. */
export function compactVnd(amount: number): { unit: CompactUnit; value: number } {
  const abs = Math.abs(amount);
  const [unit, div]: [CompactUnit, number] = abs >= 1e9 ? ["billion", 1e9] : abs >= 1e6 ? ["million", 1e6] : abs >= 1e3 ? ["thousand", 1e3] : ["unit", 1];
  return { unit, value: Math.round((amount / div) * 10) / 10 };
}
