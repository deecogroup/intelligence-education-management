// Demo-only data for the next-level proposal (#146), in the throwaway demo database only. The shared
// seed (used by the tests) has renewal rules that name no next course and classes that end after the
// 28-day lead, so the clickable demo would show no due proposal. This script, run by the demo workflow
// before the crawl, names a next course on each renewal rule of the demo center (another course offered
// at the same branch) and raises the lead days to their maximum, so seed classes are due.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-next-level.mts
//
// Refuses a database that is not on localhost. Generated seed data only; run it again at will.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-next-level: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  await withTenant(ctx, async (tx) => {
    const rules = await tx.execute(sql`
      update renewal_rule r set next_course_id = (
        select cb.course_id from course_branch cb
        where cb.tenant_id = r.tenant_id and cb.branch_id = r.branch_id and cb.course_id <> r.course_id
        order by cb.course_id limit 1)
      where r.tenant_id = ${tenant.id}`);
    await tx.execute(sql`
      insert into tenant_setting (tenant_id, key, value) values (${tenant.id}, 'schedule.next_level_lead_days', '120'::jsonb)
      on conflict (tenant_id, key) do update set value = excluded.value, updated_at = now()`);
    console.log(`Next-level demo data: ${rules.count} renewal rules name a next course, lead days 120.`);
  }, db);
} finally {
  await close();
}
