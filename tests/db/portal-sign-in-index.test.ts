// Migration 0156_portal_sign_in_index (issue #158, architecture.md "Planned: owner teaching and
// parent figures"): the partial index on the portal sign-in audit entries that the owner
// overview's portal sign-ins figure reads per month. Index only: these tests check its definition
// against PORTAL_SIGN_IN_AUDIT_ACTIONS, that the planned month query of the app role can use it
// under row security, and that the rollback drops it and the up file restores it.
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PORTAL_SIGN_IN_AUDIT_ACTIONS } from "@/lib/audit/actions";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0155, ROLLBACK_0155 } from "./rollback-0155";
import { DOWN_0156, REAPPLY_0156, ROLLBACK_0156, UP_0156 } from "./rollback-0156";

const [A] = SEED_TENANTS;
const INDEX = "audit_log_tenant_portal_sign_in_idx";

class Rollback extends Error {}

let owner: postgres.Sql;
let app: postgres.Sql;

beforeAll(() => {
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  app = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await owner.end();
  await app.end();
});

/** Runs `fn` as the given connection in a transaction that is always rolled back. */
async function rolledBack<T>(sql: postgres.Sql, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  let out: T | undefined;
  try {
    await sql.begin(async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return out as T;
}

const indexDef = async (tx: postgres.TransactionSql | postgres.Sql): Promise<string | null> =>
  ((await tx<{ def: string }[]>`select indexdef as def from pg_indexes where indexname = ${INDEX}`)[0]?.def ?? null);

describe("0156: portal sign-in audit index", () => {
  it("is a partial btree on (tenant_id, occurred_at) for exactly the portal sign-in actions", async () => {
    const def = await indexDef(owner);
    expect(def).not.toBeNull();
    expect(def).toContain("ON public.audit_log USING btree (tenant_id, occurred_at)");
    const listed = [...(def ?? "").matchAll(/'([a-z_.]+)'::text/g)].map((m) => m[1]).sort();
    expect(listed).toEqual([...PORTAL_SIGN_IN_AUDIT_ACTIONS].sort());
  });

  it("serves the app role's month read of sign-ins under row security", async () => {
    const plan = await rolledBack(app, async (tx) => {
      await tx`select set_config('app.tenant_id', ${A.id}, true)`;
      await tx`set local enable_seqscan = off`;
      const rows = await tx.unsafe<{ "QUERY PLAN": string }[]>(
        `explain select entity_id, occurred_at from audit_log
          where tenant_id = $1 and action in (${PORTAL_SIGN_IN_AUDIT_ACTIONS.map((a) => `'${a}'`).join(", ")})
            and occurred_at >= $2 and occurred_at < $3`,
        [A.id, "2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z"],
      );
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain(INDEX);
  });

  it("rolls back (index dropped) and the up file restores it", async () => {
    const out = await rolledBack(owner, async (tx) => {
      const before = await indexDef(tx);
      await tx.unsafe(ROLLBACK_0156);
      const down = await indexDef(tx);
      await tx.unsafe(DOWN_0156); // IF EXISTS: running it twice is harmless
      await tx.unsafe(REAPPLY_0156);
      return { before, down, up: await indexDef(tx) };
    });
    expect(out.before).not.toBeNull();
    expect(out.down).toBeNull();
    expect(out.up).toBe(out.before);
    // 0157 is newer (tests/db/rollback-0157.ts): REAPPLY_0156 is UP_0156 followed by REAPPLY_0157.
    expect(REAPPLY_0156.startsWith(UP_0156)).toBe(true);
  });

  it("chains after 0155: ROLLBACK_0155 rolls 0156 back first and REAPPLY_0155 re-applies it last", () => {
    expect(ROLLBACK_0155).toContain(ROLLBACK_0156);
    expect(ROLLBACK_0155.indexOf(ROLLBACK_0156)).toBeLessThan(ROLLBACK_0155.indexOf("owner_alert"));
    expect(REAPPLY_0155.endsWith(REAPPLY_0156)).toBe(true);
  });
});
