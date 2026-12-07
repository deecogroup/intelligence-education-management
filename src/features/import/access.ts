// Who may import (issue #11 AC6; roles from docs/specs/roles.md): owner, branch manager and
// sales, for their own branches. Row-level security backstops tenant, branch and the
// student-records roles; this rule adds that accountants (who may read records) do not import.
// HOOK for #6: becomes can(session, "import.run", { branchId }) in the platform's permission
// module; the shape below matches the signed-in StaffContext from #5.
import type { StaffRole } from "@/db";

export type { StaffRole };

export type StaffContext = {
  tenantId: string;
  userId: string;
  role: StaffRole;
  /** Branches the user works in. The owner sees every branch of the tenant. */
  branchIds: string[];
};

const IMPORT_ROLES: ReadonlySet<StaffRole> = new Set(["owner", "branch_manager", "sales"]);

export function canImport(ctx: StaffContext, branchId: string): boolean {
  return IMPORT_ROLES.has(ctx.role) && ctx.branchIds.includes(branchId);
}

export function canUseImport(ctx: StaffContext): boolean {
  return IMPORT_ROLES.has(ctx.role);
}
