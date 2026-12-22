// Migration 0161_analyze_import_tables (issue #534): the app role cannot ANALYZE (PostgreSQL only
// warns and skips), so a definer function does it for the tables an import writes.
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RequestContext } from "@/db/context";
import { createDb, type Db } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { sql } from "drizzle-orm";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0161, ROLLBACK_0161 } from "./rollback-0161";

const TABLES = ["enrolment", "enrolment_price", "guardian", "import_row", "lead", "payment", "payment_schedule", "student", "student_guardian", "syllabus_lesson"];
const FN = "app_analyze_import_tables";

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app.close();
  await owner.end();
});

const user = (role: string) =>
  ({ actorType: "user", tenantId: SEED_TENANTS[0].id, userId: randomUUID(), role, branchIds: [] }) as RequestContext;
const run = (ctx: RequestContext) => withTenant(ctx, (tx) => tx.execute(sql`select app_analyze_import_tables()`), app.db);

async function analyzeCounts(): Promise<Record<string, number>> {
  const rows = await owner<{ t: string; n: number }[]>`
    select relname as t, analyze_count::int as n from pg_stat_user_tables where schemaname = 'public' and relname = any(${TABLES})`;
  return Object.fromEntries(rows.map((r) => [r.t, r.n]));
}

describe("0161: planner statistics after a large import", () => {
  it.each(["owner", "branch_manager", "sales", "accountant"])("analyzes every import table for %s", async (role) => {
    const before = await analyzeCounts();
    expect(Object.keys(before).sort()).toEqual(TABLES);
    // SKIP_LOCKED may skip a table autovacuum holds at that moment, so run again until each was done.
    await expect
      .poll(async () => {
        await run(user(role));
        const after = await analyzeCounts();
        return TABLES.filter((t) => after[t] <= before[t]);
      }, { timeout: 15_000, interval: 300 })
      .toEqual([]);
  });

  it("refuses roles that never import, and the system actor", async () => {
    const system = { actorType: "system", tenantId: SEED_TENANTS[0].id, userId: null, role: null, branchIds: [] } as RequestContext;
    for (const ctx of [user("teacher"), user("hr"), system]) {
      await expect(run(ctx)).rejects.toMatchObject({ cause: { code: "42501", constraint_name: "analyze_import_tables_role" } });
    }
  });

  it("is a definer with a pinned search_path that only the app role may run, and rolls back", async () => {
    const state = (tx: postgres.TransactionSql) => tx`
      select prosecdef as definer, proconfig as config, proowner::regrole::text as owner, proacl::text as acl
        from pg_proc where proname = ${FN}`.then((r) => [...r]);
    const up = [{ definer: true, config: ["search_path=pg_catalog, public, pg_temp"], owner: "iem_owner", acl: "{iem_owner=X/iem_owner,iem_app=X/iem_owner}" }];
    class Done extends Error {}
    await owner
      .begin(async (tx) => {
        expect(await state(tx)).toEqual(up);
        await tx.unsafe(ROLLBACK_0161);
        expect(await state(tx)).toEqual([]);
        await tx.unsafe(REAPPLY_0161);
        expect(await state(tx)).toEqual(up);
        throw new Done();
      })
      .catch((e: unknown) => {
        if (!(e instanceof Done)) throw e;
      });
  });
});
