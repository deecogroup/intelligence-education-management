// The audit action list exists twice: AUDIT_ACTIONS in src/lib/audit/actions.ts (TypeScript
// type and writer validation) and the CHECK constraint audit_log_action_check (database).
// This test fails until both agree, so adding an action needs a code change AND a migration.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import { AUDIT_ACTOR_TYPES } from "@/db/schema";
import { AUDIT_ACTIONS } from "@/lib/audit/actions";

let owner: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner.close();
});

/** The quoted literals of a CHECK constraint on audit_log, as Postgres stores it. */
async function checkLiterals(name: string): Promise<string[]> {
  const rows = (await owner.db.execute(sql`
    select pg_get_constraintdef(c.oid) as def
      from pg_constraint c
     where c.conrelid = 'public.audit_log'::regclass and c.contype = 'c' and c.conname = ${name}`)) as unknown as {
    def: string;
  }[];
  expect(rows, `constraint ${name} exists`).toHaveLength(1);
  // e.g. CHECK ((action = ANY (ARRAY['auth.sign_in'::text, ...])))
  return [...rows[0].def.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) => m[1].replace(/''/g, "'"));
}

it("audit_log_action_check lists exactly AUDIT_ACTIONS", async () => {
  expect((await checkLiterals("audit_log_action_check")).sort()).toEqual([...AUDIT_ACTIONS].sort());
});

it("audit_log_actor_type_check lists exactly AUDIT_ACTOR_TYPES", async () => {
  expect((await checkLiterals("audit_log_actor_type_check")).sort()).toEqual([...AUDIT_ACTOR_TYPES].sort());
});
