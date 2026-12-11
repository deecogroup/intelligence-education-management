// Who may see the commission rules (issue #151 AC4, defaults row 36). The permission map says which
// roles may ever have the screen; for sales it also depends on the tenant setting
// `commission.sales_see_rules` (off by default), which a pure map cannot read. The database checks the
// same again (app_can_read_commission_rule, migration 0055).
import type { Tx } from "@/db";
import { authorize, ForbiddenError, type ForbiddenEntity, type PermissionAction, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";

const entityOf = (branchId?: string | null): ForbiddenEntity => (branchId ? { type: "branch", id: branchId } : { type: "tenant", id: null });

/** Whether the center lets salespeople read the commission rules of their branches. */
export const salesMaySeeRules = (tx: Tx): Promise<boolean> => getTenantSetting(tx, "commission.sales_see_rules");

/**
 * authorize() for the `commission_rules` resource, then, for sales reading, the setting
 * `commission.sales_see_rules`; off throws ForbiddenError like any other refusal (audited by the entry
 * point). Writes are the owner's alone (the map), so the setting never widens them.
 */
export async function authorizeCommissionRules(
  tx: Tx,
  ctx: PermissionContext,
  action: PermissionAction,
  branchId?: string | null,
): Promise<void> {
  authorize(ctx, action, "commission_rules", branchId ?? null, { entity: entityOf(branchId) });
  if (action === "read" && ctx.role === "sales" && !(await salesMaySeeRules(tx))) {
    throw new ForbiddenError({ ctx, action, resource: "commission_rules", branchId: branchId ?? null, reason: "role", entity: entityOf(branchId) });
  }
}
