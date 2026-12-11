// "Cash collected, refunds, transfers and pauses" report (issue #167): the URL state. Pure.
// A month range (`from`, `to`, both `YYYY-MM`) and an optional branch, in the URL (a plain GET form).
import { z } from "zod";
import { PRESET_MONTHS, type PresetMonths } from "@/components/charts/filter-bar";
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
  /** The preset (1, 3, 6 or 12 months ending with the current month) whose range equals `from`..`to`; null for a custom range. */
  months: PresetMonths | null;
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

/** `months=` (1, 3, 6 or 12): a valid value is a preset; anything else is ignored. */
export function parsePresetMonths(v: string | string[] | undefined): PresetMonths | null {
  const n = Number((first(v) ?? "").trim());
  return (PRESET_MONTHS as readonly number[]).includes(n) ? (n as PresetMonths) : null;
}

/** The preset whose range (that many months ending with `currentMonth`) is exactly `from`..`to`, or null. */
export function presetOfRange(from: string, to: string, currentMonth: string): PresetMonths | null {
  if (to !== currentMonth) return null;
  return PRESET_MONTHS.find((n) => addMonths(currentMonth, 1 - n) === from) ?? null;
}

/**
 * Lenient: a malformed or unlisted month falls back to the default; a reversed range is swapped.
 * A valid `months` wins over `from`/`to` and is resolved here, once, into `from`/`to` (reports.md section 1a):
 * everything downstream (service, drill-down links, export link) reads only the resolved range.
 */
export function parseCashParams(raw: Raw, currentMonth: string): CashReportParams {
  const typed = (first(raw.branch) ?? "").trim();
  const parsed = z.uuid().safeParse(typed);
  const branchId = parsed.success ? parsed.data.toLowerCase() : null;
  const branchProblem = typed !== "" && branchId === null;
  const preset = parsePresetMonths(raw.months);
  if (preset !== null)
    return {
      branchId,
      branchProblem,
      from: addMonths(currentMonth, 1 - preset),
      to: currentMonth,
      months: preset,
    };
  const listed = reportMonths(currentMonth);
  const pick = (v: string | string[] | undefined, fallback: string) => {
    const s = (first(v) ?? "").trim();
    return listed.includes(s) ? s : fallback;
  };
  const a = pick(raw.from, addMonths(currentMonth, 1 - CASH_DEFAULT_MONTHS));
  const b = pick(raw.to, currentMonth);
  const from = a <= b ? a : b;
  const to = a <= b ? b : a;
  return {
    branchId,
    branchProblem,
    from,
    to,
    months: presetOfRange(from, to, currentMonth),
  };
}

export function cashQuery(p: { branchId?: string | null; from?: string | null; to?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.from) s.set("from", p.from);
  if (p.to) s.set("to", p.to);
  const out = s.toString();
  return out ? `?${out}` : "";
}
