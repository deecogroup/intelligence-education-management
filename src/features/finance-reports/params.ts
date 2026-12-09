// "Earned and outstanding" report (issue #168): the URL state. Pure: no I/O, unit tested.
// Filters live in the URL (a plain GET form), so they work before JavaScript loads.
import { z } from "zod";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Months offered in the picker, newest first: this month and the 23 before it. */
export const REPORT_MONTHS_BACK = 24;

export type FinanceReportParams = {
  /** A branch named in the URL; the page checks it against the user's branches. */
  branchId: string | null;
  /** `?branch=` is present but not a UUID: ignored with a notice, the export refuses it. */
  branchProblem: boolean;
  /** `YYYY-MM`; defaults to the current month in the tenant time zone. */
  month: string;
};

/** `YYYY-MM` of a `YYYY-MM-DD` date. */
export const monthOf = (date: string) => date.slice(0, 7);

/** The months of the picker, newest first, ending at `currentMonth`. */
export function reportMonths(currentMonth: string): string[] {
  const [y, m] = currentMonth.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < REPORT_MONTHS_BACK; i++) {
    const idx = y * 12 + (m - 1) - i;
    out.push(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Lenient: a malformed or out-of-range month falls back to the current one (never an error page). */
export function parseFinanceParams(raw: Raw, currentMonth: string): FinanceReportParams {
  const typed = (first(raw.branch) ?? "").trim();
  const parsed = z.uuid().safeParse(typed);
  const branchId = parsed.success ? parsed.data.toLowerCase() : null;
  const month = (first(raw.month) ?? "").trim();
  return {
    branchId,
    branchProblem: typed !== "" && branchId === null,
    month: reportMonths(currentMonth).includes(month) ? month : currentMonth,
  };
}

export function financeQuery(p: { branchId?: string | null; month?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.month) s.set("month", p.month);
  const out = s.toString();
  return out ? `?${out}` : "";
}
