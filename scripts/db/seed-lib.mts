// Deterministic seed: two obviously fake tenants, two branches each, one user per role.
// Runs as the migration owner role. Re-running replaces the seed tenants (and only them).
// Used by scripts/db/seed.mts and the DB test suite setup.
import { eq } from "drizzle-orm";
import type { Db } from "../../src/db/client";
import {
  appUser,
  auditLog,
  branch,
  tenant,
  tenantDomain,
  tenantSetting,
  userBranch,
} from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { SEED_SETTINGS, SEED_TENANTS, type SeedTenant } from "./seed-data.mts";

export async function seedTenants(db: Db, tenants: readonly SeedTenant[] = SEED_TENANTS): Promise<void> {
  for (const t of tenants) {
    // Row-level security is forced for the owner role too, so provisioning runs inside the
    // new tenant's own context.
    await withTenant(
      { tenantId: t.id, userId: null, role: null, branchIds: [] },
      async (tx) => {
        await tx.delete(tenant).where(eq(tenant.id, t.id));
        await tx.insert(tenant).values({ id: t.id, name: t.name, primaryColor: t.primaryColor });
        await tx.insert(tenantDomain).values({ subdomain: t.subdomain, tenantId: t.id });
        await tx.insert(branch).values(t.branches.map((b) => ({ ...b, tenantId: t.id })));
        await tx.insert(appUser).values(
          t.users.map((u) => ({
            id: u.id,
            tenantId: t.id,
            email: u.email,
            fullName: u.fullName,
            role: u.role,
            passwordHash: null, // set by the auth flow (issue #5)
          })),
        );
        const links = t.users.flatMap((u) =>
          u.branchIds.map((branchId) => ({ tenantId: t.id, userId: u.id, branchId })),
        );
        await tx.insert(userBranch).values(links);
        await tx.insert(tenantSetting).values(
          Object.entries(SEED_SETTINGS).map(([key, value]) => ({ tenantId: t.id, key, value })),
        );
        await tx.insert(auditLog).values({
          tenantId: t.id,
          actorType: "system",
          action: "seed.created",
          entityType: "tenant",
          entityId: t.id,
        });
      },
      db,
    );
  }
}
