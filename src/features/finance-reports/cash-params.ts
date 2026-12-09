// "Cash collected, refunds, transfers and pauses" report (issue #167): the URL state. Pure.
// A month range (`from`, `to`, both `YYYY-MM`) and an optional branch, in the URL (a plain GET form).
import { z } from "zod";
import { reportMonths } from "./params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Months shown by default: the current month and the five before it. */
export const CASH_DEFAULT_MONTHS = 6;

export type CashReportParams = {
  branchId: string | null;
  /** `?branch=` is present but not a UUID: ignored with a notice, the export refuses it. */
  branchProblem: boolean;
  /** First month of the range, `YYYY-MM`. */
  from: string;
  /** Last month of the range, `YYYY-MM`; never before `from`. */
  to: string;
};

/** `YYYY-MM` n months after (or before, when negative) `month`. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** Every month from `from` to `to`, oldest first. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 120; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** First day of a month and the first day of the next one (the half-open range of its dates). */
export function monthBounds(from: string, to: string): { startDate: string; endExclusiveDate: string; endDate: string } {
  const endExclusiveDate = `${addMonths(to, 1)}-01`;
  const endDate = new Date(Date.parse(`${endExclusiveDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { startDate: `${from}-01`, endExclusiveDate, endDate };
}

/** Lenient: a malformed or unlisted month falls back to the default; a reversed range is swapped. */
export function parseCashParams(raw: Raw, currentMonth: string): CashReportParams {
  const typed = (first(raw.branch) ?? "").trim();
  const parsed = z.uuid().safeParse(typed);
  const branchId = parsed.success ? parsed.data.toLowerCase() : null;
  const listed = reportMonths(currentMonth);
  const pick = (v: string | string[] | undefined, fallback: string) => {
    const s = (first(v) ?? "").trim();
    return listed.includes(s) ? s : fallback;
  };
  const a = pick(raw.from, addMonths(currentMonth, 1 - CASH_DEFAULT_MONTHS));
  const b = pick(raw.to, currentMonth);
  return { branchId, branchProblem: typed !== "" && branchId === null, from: a <= b ? a : b, to: a <= b ? b : a };
}

export function cashQuery(p: { branchId?: string | null; from?: string | null; to?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.from) s.set("from", p.from);
  if (p.to) s.set("to", p.to);
  const out = s.toString();
  return out ? `?${out}` : "";
}
