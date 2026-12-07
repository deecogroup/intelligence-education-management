// Deterministic seed: two obviously fake tenants, two branches each, one user per role.
// Runs as the migration owner role. Re-running replaces the seed tenants (and only them).
// Used by scripts/db/seed.mts and the DB test suite setup.
import { createHash, randomBytes } from "node:crypto";
import { hash } from "@node-rs/argon2";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/db/client";
import {
  appUser,
  auditLog,
  branch,
  loginAttempt,
  session,
  tenant,
  tenantDomain,
  tenantSetting,
  userBranch,
} from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { SEED_PASSWORD, SEED_SETTINGS, SEED_TENANTS, type SeedTenant } from "./seed-data.mts";

/** argon2id with the 0004-auth parameters (19 MiB, 2 passes, parallelism 1). */
export const SEED_ARGON2_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Random 32 bytes hashed with sha256; the input is thrown away, so nobody can use the row. */
const unusableDigest = () => createHash("sha256").update(randomBytes(32)).digest();

export async function seedTenants(db: Db, tenants: readonly SeedTenant[] = SEED_TENANTS): Promise<void> {
  // One hash for all seeded users (fake centers only); argon2id defaults to a random salt.
  const passwordHash = await hash(SEED_PASSWORD, SEED_ARGON2_OPTIONS);
  const now = new Date();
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
            passwordHash,
            passwordChangedAt: now,
          })),
        );
        const links = t.users.flatMap((u) =>
          u.branchIds.map((branchId) => ({ tenantId: t.id, userId: u.id, branchId })),
        );
        await tx.insert(userBranch).values(links);
        await tx.insert(tenantSetting).values(
          Object.entries(SEED_SETTINGS).map(([key, value]) => ({ tenantId: t.id, key, value })),
        );
        // One session and one failed attempt per center, so the isolation suite has rows in
        // every table. The session token is random and discarded: the row cannot sign anyone
        // in. The attempt uses a documentation IP (192.0.2.0/24) and a random email digest, so
        // it never counts towards a real rate limit.
        const ownerUser = t.users.find((u) => u.role === "owner")!;
        await tx.insert(session).values({
          tokenHash: unusableDigest(),
          tenantId: t.id,
          userId: ownerUser.id,
          createdAt: now,
          lastSeenAt: now,
          idleExpiresAt: new Date(now.getTime() + 14 * DAY_MS),
          expiresAt: new Date(now.getTime() + 30 * DAY_MS),
          ip: "192.0.2.10",
          userAgent: "seed",
          authMethod: "password",
        });
        await tx.insert(loginAttempt).values({
          tenantId: t.id,
          emailHmac: unusableDigest(),
          ip: "192.0.2.10",
          success: false,
          reason: "wrong_password",
          createdAt: now,
        });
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
