// Read-only database access for end-to-end checks (audit entries), as the APP role with the
// owner's context of a seed center: RLS applies as in the app. Uses DATABASE_URL from the
// environment or .env.local (playwright.config.ts loads it).
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

export const SEED = { A: SEED_TENANTS[0], B: SEED_TENANTS[1] };
export type SeedCenter = (typeof SEED_TENANTS)[number];

export const seedUser = (t: SeedCenter, role: string) => t.users.find((u) => u.role === role)!;

export type DeniedEntry = {
  branch_id: string | null;
  actor_user_id: string | null;
  entity_type: string;
  data: { permission?: string; role?: string } | null;
};

/** `permission.denied` entries of a user since `since`, newest first. */
export async function deniedEntriesOf(t: SeedCenter, userId: string, since: Date): Promise<DeniedEntry[]> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for audit checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    return await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      async (tx) =>
        (await tx.execute(sql`select branch_id, actor_user_id, entity_type, data from audit_log
          where action = 'permission.denied' and actor_user_id = ${userId} and occurred_at >= ${since.toISOString()}::timestamptz
          order by occurred_at desc`)) as unknown as DeniedEntry[],
      db,
    );
  } finally {
    await close();
  }
}

export type AuditEntry = { action: string; entity_type: string; entity_id: string | null; branch_id: string | null; data: Record<string, unknown> | null };

/** Audit entries with `action` written by a user since `since`, newest first. */
export async function auditEntriesOf(t: SeedCenter, userId: string, action: string, since: Date): Promise<AuditEntry[]> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for audit checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    return await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      async (tx) =>
        (await tx.execute(sql`select action, entity_type, entity_id, branch_id, data from audit_log
          where action = ${action} and actor_user_id = ${userId} and occurred_at >= ${since.toISOString()}::timestamptz
          order by occurred_at desc`)) as unknown as AuditEntry[],
      db,
    );
  } finally {
    await close();
  }
}
