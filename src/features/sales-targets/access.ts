// Who may read and set monthly sales targets (issue #150, defaults rows 141, 181; roles.md). The
// permission map decides the roles and branches; for branch managers writing it also depends on the
// tenant setting `sales.targets_branch_manager_edit` (off by default), which a pure map cannot read.
// The database checks the same again (app_can_read_commission, app_can_set_sales_target).
import type { Tx } from "@/db";
import {
  authorize,
  can,
  ForbiddenError,
  listFilter,
  type ForbiddenEntity,
  type ListFilter,
  type PermissionContext,
} from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";

const entityOf = (branchId?: string | null): ForbiddenEntity => (branchId ? { type: "branch", id: branchId } : { type: "tenant", id: null });

/** Whether the center lets branch managers set the targets of their branches. */
export const branchManagersMaySetTargets = (tx: Tx): Promise<boolean> => getTenantSetting(tx, "sales.targets_branch_manager_edit");

/**
 * The branches and, for sales, the user whose targets the caller may read. Throws ForbiddenError for HR,
 * teachers and a `branchId` the caller does not hold. A salesperson's scope is `own`: `ownUserId` is the
 * caller and the service filters by it.
 */
export function salesTargetScope(ctx: PermissionContext, branchId?: string | null): ListFilter {
  const filter = listFilter(ctx, "read", "sales_targets");
  if (branchId) authorize(ctx, "read", "sales_targets", branchId, { subjectUserId: filter.ownUserId ?? undefined, entity: entityOf(branchId) });
  return filter;
}

/**
 * authorize() for writing targets at a branch, then, for a branch manager, the setting
 * `sales.targets_branch_manager_edit`; off throws ForbiddenError like any other refusal (audited by
 * the entry point).
 */
export async function authorizeSalesTargetWrite(tx: Tx, ctx: PermissionContext, branchId?: string | null): Promise<void> {
  authorize(ctx, "write", "sales_targets", branchId ?? null, { entity: entityOf(branchId) });
  if (ctx.role === "branch_manager" && !(await branchManagersMaySetTargets(tx))) {
    throw new ForbiddenError({ ctx, action: "write", resource: "sales_targets", branchId: branchId ?? null, reason: "role", entity: entityOf(branchId) });
  }
}

/** Boolean form of authorizeSalesTargetWrite for screens (hide the inputs when false). */
export async function canSetTargets(tx: Tx, ctx: PermissionContext, branchId: string): Promise<boolean> {
  if (!can(ctx, "write", "sales_targets", branchId)) return false;
  return ctx.role !== "branch_manager" || (await branchManagersMaySetTargets(tx));
}
