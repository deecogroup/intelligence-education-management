// Who may read commission (issue #152, defaults rows 34, 158, 160, 161; roles.md). The permission map
// decides the roles and branches; the database checks the same again (app_can_read_commission,
// restricted_commission_select). Server only: HR and teachers are refused here (403, audited by the
// entry point) before anything is looked up.
import type { Tx } from "@/db";
import {
  allowedBranchIdsFor,
  authorize,
  listFilter,
  type ListFilter,
  type PermissionContext,
} from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";

/** Whether the center lets salespeople see the rate and fixed amount on their own commission lines. */
export const salesMaySeeRuleColumns = (tx: Tx): Promise<boolean> => getTenantSetting(tx, "commission.sales_see_rules");

/**
 * The branches and, for sales, the user whose commission rows the caller may read. Throws
 * ForbiddenError for HR, teachers and a `branchId` the caller does not hold. A salesperson's scope
 * is `own`: `ownUserId` is the caller and the service filters by it.
 */
export function commissionScope(ctx: PermissionContext, branchId?: string | null): ListFilter {
  const filter = listFilter(ctx, "read", "commission");
  if (branchId) authorize(ctx, "read", "commission", branchId, { subjectUserId: filter.ownUserId ?? undefined });
  return filter;
}

/** The branches whose unassigned payments the caller may read. Throws ForbiddenError for sales, HR and teachers. */
export function unassignedBranchIds(ctx: PermissionContext, branchId?: string | null): string[] {
  authorize(ctx, "read", "commission_unassigned", branchId ?? null);
  return branchId ? [branchId] : allowedBranchIdsFor(ctx, "read", "commission_unassigned");
}
