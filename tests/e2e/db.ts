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

/**
 * A user agent unique to one test or one request. The app stores the user agent on every
 * audit entry, so entries can be attributed to exactly the requests that sent it: parallel
 * tests (phone and desktop projects, other specs signing in as the same seed user) can never
 * satisfy each other's audit checks. Letters only, so the audit's personal-data filter keeps it.
 */
export function auditMarker(): string {
  const letters = Array.from({ length: 16 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
  return `iem-e2e-audit-${letters}`;
}

export type TaggedDeniedEntry = DeniedEntry & { id: string; user_agent: string | null };

/** `permission.denied` entries of `userId` sent with user agent `userAgent` (auditMarker()), oldest first. */
export async function deniedEntriesTagged(t: SeedCenter, userId: string, userAgent: string): Promise<TaggedDeniedEntry[]> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for audit checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    return await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      async (tx) =>
        (await tx.execute(sql`select id::text, branch_id, actor_user_id, entity_type, data, user_agent from audit_log
          where action = 'permission.denied' and actor_user_id = ${userId} and user_agent = ${userAgent}
          order by id`)) as unknown as TaggedDeniedEntry[],
      db,
    );
  } finally {
    await close();
  }
}

/** Entries in `after` whose id is not in `before`. */
export function newEntries<T extends { id: string }>(before: T[], after: T[]): T[] {
  const seen = new Set(before.map((e) => e.id));
  return after.filter((e) => !seen.has(e.id));
}

/** Removes courses an end-to-end test created (exact names), with their offers and fees, as the owner. */
export async function deleteCoursesNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for clean-up (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    await withTenant({ tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) }, async (tx) => {
      for (const name of names) {
        const ids = sql`(select id from course where tenant_id = ${t.id} and name = ${name})`;
        await tx.execute(sql`delete from course_fee where course_id in ${ids}`);
        await tx.execute(sql`delete from course_branch where course_id in ${ids}`);
        await tx.execute(sql`delete from course where tenant_id = ${t.id} and name = ${name}`);
      }
    }, db);
  } finally {
    await close();
  }
}

/** The owner's context of a seed center, for clean-up as the APP role (RLS applies). */
async function asOwner(t: SeedCenter, fn: (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<void>): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for clean-up (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    await withTenant({ tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) }, fn, db);
  } finally {
    await close();
  }
}

/** Removes rooms an end-to-end test created (exact names; unused rooms only). */
export async function deleteRoomsNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) await tx.execute(sql`delete from room where tenant_id = ${t.id} and name = ${name}`);
  });
}

/** Removes closures an end-to-end test created: by exact name, or EVERY closure (center-wide and branch) starting in `years`; pass only far-future test years. */
export async function deleteHolidays(t: SeedCenter, opts: { names?: string[]; years?: number[] }): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const name of opts.names ?? []) await tx.execute(sql`delete from holiday where tenant_id = ${t.id} and name = ${name}`);
    for (const y of opts.years ?? []) {
      await tx.execute(sql`delete from holiday where tenant_id = ${t.id} and start_date between ${`${y}-01-01`}::date and ${`${y}-12-31`}::date`);
    }
  });
}
