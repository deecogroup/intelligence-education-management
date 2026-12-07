// Data conversion of migration 0003 (audit_log user_agent / anonymous actor / action list), up
// and down. Everything runs in ONE owner transaction that is always rolled back: the down SQL
// puts audit_log back in its 0002 shape, 0002-shaped rows are inserted, then the up and down
// SQL are applied and checked. The database is left migrated and seeded as it was.
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

const TAG = "0003_audit_log_actor_action_user_agent";
const DIR = path.resolve(import.meta.dirname, "../../drizzle");
const upSql = readFileSync(path.join(DIR, `${TAG}.sql`), "utf8");
const downSql = readFileSync(path.join(DIR, "down", `${TAG}.sql`), "utf8");
const LONG_UA = "x".repeat(300);

class Rollback extends Error {}

let sql: postgres.Sql;

beforeAll(() => {
  sql = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

type Row = { request_id: string; actor_type: string; user_agent: string | null; data: unknown };

/** Runs fn inside a transaction that is always rolled back. */
async function inRolledBackTx(fn: (tx: postgres.TransactionSql) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

/** Back to the 0002 shape and insert pre-0003 rows tagged with a request id prefix. */
async function seed0002(tx: postgres.TransactionSql, prefix: string, extraActions: string[] = []) {
  await tx.unsafe(downSql);
  // Owner role is subject to FORCE RLS too; lifted only inside this rolled-back transaction.
  await tx.unsafe(`ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY`);
  const [{ id: tenantId }] = await tx<{ id: string }[]>`select id from tenant order by id limit 1`;
  const userId = "00000000-0000-4000-8000-000000000003"; // actor_user_id has no FK
  await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
  const rows: [string, string, string | null, string, unknown][] = [
    // request_id, actor_type, actor_user_id, action, data
    ["ua-only", "user", userId, "auth.sign_in", { userAgent: "Mozilla/5.0 test" }],
    ["ua-plus", "user", userId, "auth.sign_out", { userAgent: "UA2", reason: "manual" }],
    ["ua-null", "user", userId, "auth.sign_in", { userAgent: null, reason: "kept" }],
    ["ua-long", "user", userId, "auth.sign_in", { userAgent: LONG_UA }],
    ["anon", "user", null, "auth.sign_in_failed", { userAgent: "UA3", email: "fake@example.test" }],
    ["sys", "system", null, "seed.created", null],
    ["leftover", "user", null, "test.inserted", { n: 1 }],
    ...extraActions.map((a, i) => [`extra-${i}`, "system", null, a, null] as [string, string, null, string, null]),
  ];
  for (const [rid, actorType, actor, action, data] of rows) {
    await tx`
      insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, data, request_id)
      values (${tenantId}, ${actorType}, ${actorType === "user" ? actor : null}, ${action}, 'test',
              ${data === null ? null : tx.json(data as postgres.JSONValue)}, ${`${prefix}${rid}`})`;
  }
  await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
}

async function read(tx: postgres.TransactionSql, prefix: string, withUa: boolean): Promise<Record<string, Row>> {
  const cols = withUa ? "user_agent" : "null::text as user_agent";
  await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
  const rows = await tx.unsafe<Row[]>(
    `select request_id, actor_type, ${cols}, data from audit_log where request_id like $1`,
    [`${prefix}%`],
  );
  await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
  return Object.fromEntries(rows.map((r) => [r.request_id.slice(prefix.length), r]));
}

it("0003 up converts 0002-shaped rows and down restores them", async () => {
  const p = `mig0003-${Date.now()}-`;
  await inRolledBackTx(async (tx) => {
    await seed0002(tx, p);
    const before = await read(tx, p, false);
    expect(Object.keys(before)).toHaveLength(7);

    await tx.unsafe(upSql);
    const up = await read(tx, p, true);
    expect(up["ua-only"]).toMatchObject({ actor_type: "user", user_agent: "Mozilla/5.0 test", data: null });
    expect(up["ua-plus"]).toMatchObject({ user_agent: "UA2", data: { reason: "manual" } });
    // JSON null and over-long values are not moved: they stay in data, untouched.
    expect(up["ua-null"]).toMatchObject({ user_agent: null, data: { userAgent: null, reason: "kept" } });
    expect(up["ua-long"]).toMatchObject({ user_agent: null, data: { userAgent: LONG_UA } });
    expect(up["anon"]).toMatchObject({ actor_type: "anonymous", user_agent: "UA3", data: { email: "fake@example.test" } });
    expect(up["sys"]).toMatchObject({ actor_type: "system", user_agent: null, data: null });
    expect(up["leftover"]).toBeUndefined();

    await tx.unsafe(downSql);
    const down = await read(tx, p, false);
    const [{ has }] = await tx<{ has: boolean }[]>`
      select exists (select 1 from information_schema.columns
                      where table_name = 'audit_log' and column_name = 'user_agent') as has`;
    expect(has).toBe(false);
    // Every surviving row is exactly as it was before 0003 (test.* leftovers are gone).
    const expected = { ...before };
    delete expected.leftover;
    expect(down).toEqual(expected);
  });
});

it("0003 up aborts on an unknown non-test action instead of dropping it", async () => {
  const p = `mig0003-unknown-${Date.now()}-`;
  await inRolledBackTx(async (tx) => {
    await seed0002(tx, p, ["billing.mystery"]);
    await expect(tx.savepoint((sp) => sp.unsafe(upSql))).rejects.toThrow(/billing\.mystery/);
  });
});

it("leaves the database at 0003 afterwards", async () => {
  const [{ has }] = await sql<{ has: boolean }[]>`
    select exists (select 1 from information_schema.columns
                    where table_name = 'audit_log' and column_name = 'user_agent') as has`;
  expect(has).toBe(true);
});
