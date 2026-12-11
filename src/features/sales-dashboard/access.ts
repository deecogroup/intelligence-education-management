// Who may read the sales dashboard (issue #164, defaults rows 34, 68, 141, 190; roles.md). The permission
// map decides the roles and branches; the database checks the same again (commission_line, sales_target
// and app_sales_leaderboard). Server only: HR and teachers are refused here (403, audited by the entry
// point) before anything is looked up. Sales read their own figures only.
import {
  authorize,
  ForbiddenError,
  listFilter,
  type ForbiddenEntity,
  type ListFilter,
  type PermissionContext,
} from "@/lib/permissions/map";

const entityOf = (branchId?: string | null): ForbiddenEntity => (branchId ? { type: "branch", id: branchId } : { type: "tenant", id: null });

/**
 * The branches and, for sales, the user whose figures the caller may read. Throws ForbiddenError for HR
 * and teachers, for a `branchId` the caller does not hold (reason `branch`) and for a salesperson asking
 * about someone else (reason `own`). A salesperson's scope is `own`: `ownUserId` is the caller.
 */
export function salesDashboardScope(ctx: PermissionContext, branchId?: string | null, salesUserId?: string | null): ListFilter {
  const filter = listFilter(ctx, "read", "sales_dashboard");
  if (branchId) authorize(ctx, "read", "sales_dashboard", branchId, { subjectUserId: filter.ownUserId ?? undefined, entity: entityOf(branchId) });
  if (filter.ownUserId && salesUserId && salesUserId !== filter.ownUserId) {
    throw new ForbiddenError({ ctx, action: "read", resource: "sales_dashboard", branchId: branchId ?? null, reason: "own", entity: { type: "app_user", id: salesUserId } });
  }
  return filter;
}
