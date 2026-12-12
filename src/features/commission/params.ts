// URL state of the commission screens (issue #152): `month` (YYYY-MM), `branch`, `salesUserId`. Pure.
// Lenient: a malformed value is dropped and reported, never thrown.
import { z } from "zod";
import { addMonths, parseMonth } from "./form";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

export type CommissionParams = {
  /** A valid `YYYY-MM`, or undefined for "the current month". */
  month: string | undefined;
  monthProblem: boolean;
  branchId: string | null;
  salesUserId: string | null;
};

export function parseCommissionParams(raw: Raw): CommissionParams {
  const m = first(raw.month);
  const month = m === "" ? undefined : (parseMonth(m) ?? undefined);
  const uuid = (v: string) => {
    const p = z.uuid().safeParse(v);
    return p.success ? p.data.toLowerCase() : null;
  };
  return { month, monthProblem: m !== "" && month === undefined, branchId: uuid(first(raw.branch)), salesUserId: uuid(first(raw.salesUserId)) };
}

/** The months the picker offers: the current month and the 11 before it, plus the chosen one when older. */
export function pickerMonths(current: string, chosen: string): string[] {
  const list = Array.from({ length: 12 }, (_, i) => addMonths(current, -i));
  return list.includes(chosen) ? list : [...list, chosen].sort().reverse();
}

export function commissionQuery(p: { month?: string | null; months?: number | null; branchId?: string | null; salesUserId?: string | null }): string {
  const s = new URLSearchParams();
  if (p.month) s.set("month", p.month);
  if (p.months) s.set("months", String(p.months));
  if (p.branchId) s.set("branch", p.branchId);
  if (p.salesUserId) s.set("salesUserId", p.salesUserId);
  const q = s.toString();
  return q ? `?${q}` : "";
}
