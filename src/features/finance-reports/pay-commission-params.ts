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
