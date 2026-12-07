import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { appUser, branch, userBranch, withTenant, type Tx } from "@/db";
import { env } from "@/lib/env";
import { fileStorage } from "@/lib/storage";
import { resolveSite } from "@/lib/tenancy/site";
import { canUseImport, type StaffContext, type StaffRole } from "./access";
import { DbImportRepository } from "./repository";
import type { ImportDeps } from "./service";

// Wiring for the import routes and page.
//
// Who is asking: TEMPORARY until sign-in (#5) and role checks (#6) merge. Until then the
// wizard runs only with FEATURE_IMPORT_WIZARD=demo (localhost only, see env.ts): the center
// comes from the subdomain as usual, and the user is the seeded fake staff member of the role
// named in the x-demo-role header (owner by default), with their real branches. Everything
// else is real: the database under row-level security, and private file storage.
// HOOK for #5/#6: replace importStaffContext() with `(await requireStaff()).ctx` and the
// canImport() calls with can(session, "import.run", { branchId }); nothing else changes.

export function importWizardEnabled(): boolean {
  return env().FEATURE_IMPORT_WIZARD === "demo";
}

// The demo acts without sign-in, so it only ever reaches the seeded fake centers
// (scripts/db/seed-data.mts), never a real tenant in the same database.
const SEED_TENANT_ID = /^00000000-0000-4000-8000-00000000[ab]000$/;

const STAFF_ROLES: readonly StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];

/** The staff context for an import request, or null (no center, no such user): answer 404. */
export async function importStaffContext(headers: Pick<Headers, "get">): Promise<StaffContext | null> {
  if (!importWizardEnabled()) return null;
  const site = await resolveSite(headers.get("host"));
  if (site.kind !== "tenant" || !SEED_TENANT_ID.test(site.tenant.tenantId)) return null;
  const tenantId = site.tenant.tenantId;
  const asked = headers.get("x-demo-role") as StaffRole | null;
  const role = asked && STAFF_ROLES.includes(asked) ? asked : "owner";

  return withTenant({ tenantId, userId: null, role: null, branchIds: [] }, async (tx) => {
    const [user] = await tx
      .select({ id: appUser.id })
      .from(appUser)
      .where(and(eq(appUser.tenantId, tenantId), eq(appUser.role, role), eq(appUser.status, "active")))
      .orderBy(asc(appUser.email))
      .limit(1);
    if (!user) return null;
    const branches =
      role === "owner"
        ? await tx
            .select({ id: branch.id })
            .from(branch)
            .where(and(eq(branch.tenantId, tenantId), eq(branch.status, "active")))
        : await tx
            .select({ id: userBranch.branchId })
            .from(userBranch)
            .where(and(eq(userBranch.tenantId, tenantId), eq(userBranch.userId, user.id)));
    return { tenantId, userId: user.id, role, branchIds: branches.map((b) => b.id) };
  });
}

/** Branches the user may import into, for the branch picker (names only). */
export async function importBranches(ctx: StaffContext): Promise<{ id: string; name: string }[]> {
  if (!canUseImport(ctx) || ctx.branchIds.length === 0) return [];
  return withTenant(ctx, (tx) =>
    tx
      .select({ id: branch.id, name: branch.name })
      .from(branch)
      .where(and(inArray(branch.id, [...ctx.branchIds]), eq(branch.status, "active")))
      .orderBy(asc(branch.name)),
  );
}

/** Service dependencies for one request, bound to its transaction. */
export function importDeps(tx: Tx): ImportDeps {
  return { storage: fileStorage(), repo: new DbImportRepository(tx), newId: randomUUID, now: () => new Date() };
}
