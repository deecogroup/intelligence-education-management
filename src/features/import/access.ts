// Who may import. Role names follow docs/specs/roles.md.
// TEMPORARY: the real request context (signed-in user, tenant, role, allowed branches)
// comes from auth (#5) and role × branch checks (#6). Until then this file holds the
// shape and the rule, and the routes use a demo context behind a feature flag.

export type StaffRole = "owner" | "branch_manager" | "accountant" | "hr" | "sales" | "teacher";

export type StaffContext = {
  tenantId: string;
  userId: string;
  role: StaffRole;
  /** Branches the user works in. The owner sees every branch of the tenant. */
  branchIds: readonly string[];
};

const IMPORT_ROLES: ReadonlySet<StaffRole> = new Set(["owner", "branch_manager", "sales"]);

export function canImport(ctx: StaffContext, branchId: string): boolean {
  return IMPORT_ROLES.has(ctx.role) && ctx.branchIds.includes(branchId);
}

export function canUseImport(ctx: StaffContext): boolean {
  return IMPORT_ROLES.has(ctx.role);
}
