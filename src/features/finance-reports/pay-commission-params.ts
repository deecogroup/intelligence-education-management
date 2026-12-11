import type { PresetMonths } from "@/components/charts/filter-bar";
import { PRESET_MONTHS } from "@/components/charts/filter-bar";
import { addMonths, parseCashParams, type CashReportParams } from "./cash-params";
import type { PermissionContext } from "@/lib/permissions/map";
import { allowedBranchIdsFor } from "@/lib/permissions/map";

/**
 * The branches a pay and commission request covers (issue #170): the branch named (already
 * authorised) or the switcher's scope, limited to the branches where the caller reads `pay_report`.
 * Commission readers hold the same branches for both resources, so one list serves both sections.
 */
export function payCommissionBranchIds(ctx: PermissionContext, branchParam: string | null, scopeBranchIds: readonly string[]): string[] {
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "pay_report"));
  return (branchParam ? [branchParam] : [...scopeBranchIds]).filter((id) => allowed.has(id));
}

/** Query string of this report: branch, month range and the hidden series (`hide=`); empty parts left out. */
export function payCommissionQuery(p: { branchId?: string | null; from?: string | null; to?: string | null; hide?: readonly string[] }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.from) s.set("from", p.from);
  if (p.to) s.set("to", p.to);
  if (p.hide && p.hide.length > 0) s.set("hide", p.hide.join(","));
  const out = s.toString();
  return out ? `?${out}` : "";
}

/**
 * Link of a payroll-period figure (issue #331, spec section 3: a link opens rows filtered the same way, else the figure is plain text).
 * The payroll list filters by month only and lists the caller's readable branches, so a figure for one branch links there only
 * when that branch is all the caller can read. Null = plain figure.
 */
export function payrollDrillHref(opts: { canPayroll: boolean; month: string; branchId: string | null; readableBranchIds: readonly string[] }): string | null {
  if (!opts.canPayroll) return null;
  if (opts.branchId !== null && !(opts.readableBranchIds.length === 1 && opts.readableBranchIds[0] === opts.branchId)) return null;
  return `/staff/payroll?month=${opts.month}`;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** `months=` (1, 3, 6 or 12): a valid value is a preset; anything else is ignored. */
function parsePresetMonths(v: string | string[] | undefined): PresetMonths | null {
  const n = Number((first(v) ?? "").trim());
  return (PRESET_MONTHS as readonly number[]).includes(n) ? (n as PresetMonths) : null;
}

/** The preset whose range (that many months ending with `currentMonth`) is exactly `from`..`to`, or null. */
function presetOfRange(from: string, to: string, currentMonth: string): PresetMonths | null {
  if (to !== currentMonth) return null;
  return PRESET_MONTHS.find((n) => addMonths(currentMonth, 1 - n) === from) ?? null;
}

export type PayCommissionParams = CashReportParams & { months: PresetMonths | null };

/**
 * The URL state: `parseCashParams` plus the optional `months` preset (1, 3, 6 or 12 months ending with the current month,
 * docs/specs/reports.md section 1a), which wins over `from`/`to` and is resolved here once. Without it the range is read as
 * before and the preset whose range it equals is the active one.
 * TODO(PR 407): `parseCashParams` will return `months` itself once PR 407 (cash collected) merges; then drop this wrapper and
 * the local `parsePresetMonths`/`presetOfRange` copies and use that parser.
 */
export function parsePayCommissionParams(raw: Record<string, string | string[] | undefined>, currentMonth: string): PayCommissionParams {
  const base = parseCashParams(raw, currentMonth);
  const preset = parsePresetMonths(raw.months);
  if (preset !== null) return { ...base, from: addMonths(currentMonth, 1 - preset), to: currentMonth, months: preset };
  return { ...base, months: presetOfRange(base.from, base.to, currentMonth) };
}
