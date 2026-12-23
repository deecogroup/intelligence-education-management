// Who may read, build and approve commission statements (issue #153, defaults rows 34, 179, 180; roles.md).
// The permission map decides the roles and branches; the database checks the same again
// (commission_statement policies, app_commission_build_statements, commission_statement_guard).
import type { Tx } from "@/db";
import {
  allowedBranchIdsFor,
  authorize,
  ForbiddenError,
  listFilter,
  type ListFilter,
  type PermissionContext,
} from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";

/** Whether the center lets salespeople see the rate and amounts of the commission rules (rows 36, 167). */
export const salesMaySeeRules = (tx: Tx): Promise<boolean> => getTenantSetting(tx, "commission.sales_see_rules");

/**
 * The branches (and, for sales, the user) whose statements the caller reads. Throws ForbiddenError for HR
 * and teachers, and for a `branchId` the caller does not hold.
 */
export function statementReadScope(ctx: PermissionContext, branchId?: string | null): ListFilter {
  const filter = listFilter(ctx, "read", "commission_statements");
  if (branchId) authorize(ctx, "read", "commission_statements", branchId, { subjectUserId: filter.ownUserId ?? undefined });
  return filter;
}

/** The role check before a statement id is looked up: HR and teachers get 403 whatever the id. */
export const authorizeStatementRole = (ctx: PermissionContext): ListFilter => listFilter(ctx, "read", "commission_statements");

/**
 * The check of the month export, for the people who see a whole team: throws ForbiddenError for HR,
 * teachers and sales (`own` scope), and for a branch the caller does not hold. Shared by the download
 * route (before the request is counted, ADR 0021) and the service.
 */
export function authorizeStatementMonthExport(ctx: PermissionContext, branchId: unknown): void {
  const branchArg = typeof branchId === "string" ? branchId.toLowerCase() : null;
  const scope = statementReadScope(ctx, branchArg);
  if (scope.ownUserId) throw new ForbiddenError({ ctx, action: "read", resource: "commission_statements", branchId: branchArg, reason: "own" });
}

/** Whether the caller may read this statement. The service answers `not_found` when not (never 403 with details). */
export function maySeeStatement(ctx: PermissionContext, s: { branchId: string; salesUserId: string; status: string }): boolean {
  const scope = listFilter(ctx, "read", "commission_statements");
  if (!scope.branchIds.includes(s.branchId)) return false;
  if (scope.ownUserId) return s.salesUserId === scope.ownUserId && s.status === "approved";
  return true;
}

/** Branches where the caller builds and discards statements. */
export const buildableBranchIds = (ctx: PermissionContext): string[] => allowedBranchIdsFor(ctx, "write", "commission_statements");
