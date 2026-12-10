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
