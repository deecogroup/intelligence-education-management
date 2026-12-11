import "server-only";
import { asc, inArray } from "drizzle-orm";
import { cache } from "react";
import { branch, withTenant } from "@/db";
import { requireStaff, type StaffSession } from "@/lib/auth";
import { readBranchCookie } from "./branch-cookie";
import { branchScopeFromSelection, type BranchScope } from "./branch-scope";

export type AllowedBranch = { id: string; name: string; /** "closed" branches are archived. */ status: string };

/**
 * Names of the session's branches, in branch-code order, for the switcher and branch pickers.
 * Branch names are not restricted (architecture.md §2: tenant-level table); only the user's
 * own branches are returned.
 */
export const listAllowedBranches = cache(async (session: StaffSession): Promise<AllowedBranch[]> => {
  if (session.branchIds.length === 0) return [];
  return withTenant(session.ctx, (tx) =>
    tx
      .select({ id: branch.id, name: branch.name, status: branch.status })
      .from(branch)
      .where(inArray(branch.id, session.branchIds))
      .orderBy(asc(branch.code)),
  );
});

/**
 * The signed-in user's branch scope for this request: the switcher's choice from the cookie,
 * re-validated against the session's branches (branch-scope.ts). Memoised per request.
 * Calls requireStaff(), so callers are dynamic (render inside <Suspense>).
 */
export const getBranchScope = cache(async (): Promise<BranchScope> => {
  const session = await requireStaff();
  return branchScopeFromSelection(session, await readBranchCookie());
});
