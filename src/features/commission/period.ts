// The period of the commission dashboards (issue #389, docs/specs/reports.md section 1a): `months` (1, 3, 6 or 12,
// default 6) resolved once into `from`/`to`, with `month` as the last month of the period (an old link, a drill-down;
// absent = the default month: the current one on the overview, the previous one on the statements list). Pure.
import { PRESET_MONTHS, type PresetMonths } from "@/components/charts/filter-bar";
import { addMonths } from "./form";

/** Months shown by default. */
export const COMMISSION_DEFAULT_MONTHS: PresetMonths = 6;

/** The months the trend chart shows: the period, but never fewer than six (one month is no trend). */
export const chartMonthCount = (count: number): number => Math.max(count, 6);

// TODO(#389): switch to the shared months parser once PR 407 (cash report, `parsePresetMonths`) has merged.
/** `months=` (1, 3, 6 or 12): a valid value is a preset; anything else is ignored. */
export function parsePresetMonths(v: string | string[] | undefined): PresetMonths | null {
  const n = Number((Array.isArray(v) ? v[0] : v)?.trim() ?? "");
  return (PRESET_MONTHS as readonly number[]).includes(n) ? (n as PresetMonths) : null;
}

export type CommissionPeriod = {
  /** First and last month of the period, `YYYY-MM`. */
  from: string;
  to: string;
  count: PresetMonths;
  /** The preset to mark: only while the period ends with the default month (a bookmark keeps moving). */
  active: PresetMonths | null;
};

export function commissionPeriod(p: { months: PresetMonths | null; month: string | undefined }, defaultMonth: string): CommissionPeriod {
  const count = p.months ?? COMMISSION_DEFAULT_MONTHS;
  const to = p.month ?? defaultMonth;
  return { from: addMonths(to, 1 - count), to, count, active: to === defaultMonth ? count : null };
}
