// URL state and input schema of the sales dashboard (issue #164, #388): `months` (1, 3, 6 or 12, default 6),
// `month` (YYYY-MM, the last month of the period; absent = the current month), `branch`, `salesUserId`. Pure.
// Lenient: a malformed value is dropped and reported, never thrown.
import { z } from "zod";
import { PRESET_MONTHS, type PresetMonths } from "@/components/charts/filter-bar";
import { addMonths } from "@/features/commission/form";
import { parseCommissionParams, pickerMonths, type CommissionParams } from "@/features/commission/params";

export { pickerMonths };

/** Months shown by default (reports.md section 1a): the period is this many months ending with `month`. */
export const DASHBOARD_DEFAULT_MONTHS: PresetMonths = 6;

export type DashboardParams = CommissionParams & {
  /** A valid `months=` preset, or null when absent or not one of 1, 3, 6, 12. */
  months: PresetMonths | null;
};

// TODO(#388): switch to the shared months parser once PR 407 (cash report, `parsePresetMonths`) has merged.
function parsePresetMonths(v: string | string[] | undefined): PresetMonths | null {
  const n = Number((Array.isArray(v) ? v[0] : v)?.trim() ?? "");
  return (PRESET_MONTHS as readonly number[]).includes(n) ? (n as PresetMonths) : null;
}

export const parseDashboardParams = (raw: Record<string, string | string[] | undefined>): DashboardParams => ({ ...parseCommissionParams(raw), months: parsePresetMonths(raw.months) });

export type DashboardPeriod = {
  /** First and last month of the period, `YYYY-MM`. */
  from: string;
  to: string;
  /** Number of months in the period. */
  count: PresetMonths;
  /** The preset to mark as the current one: only when the period ends with the current month (a bookmark keeps moving). */
  active: PresetMonths | null;
};

/** `months` resolved once into `from`/`to` (reports.md section 1a); everything downstream reads only the resolved range. */
export function dashboardPeriod(p: Pick<DashboardParams, "months" | "month">, currentMonth: string): DashboardPeriod {
  const count = p.months ?? DASHBOARD_DEFAULT_MONTHS;
  const to = p.month ?? currentMonth;
  return { from: addMonths(to, 1 - count), to, count, active: to === currentMonth ? count : null };
}

/** The service input: all optional. `span` is the number of months the trend read returns (default 6). */
export const dashboardSchema = z.strictObject({
  month: z.string().trim().optional(),
  branchId: z.uuid().optional(),
  salesUserId: z.uuid().optional(),
  span: z.number().int().min(1).max(24).optional(),
});

export function dashboardQuery(p: { month?: string | null; months?: number | null; branchId?: string | null; salesUserId?: string | null }): string {
  const s = new URLSearchParams();
  if (p.month) s.set("month", p.month);
  if (p.months) s.set("months", String(p.months));
  if (p.branchId) s.set("branch", p.branchId);
  if (p.salesUserId) s.set("salesUserId", p.salesUserId);
  const q = s.toString();
  return q ? `?${q}` : "";
}
