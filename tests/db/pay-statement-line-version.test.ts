// Pay statement lines raise the statement's version in the database (issue #317 AC1, migration 0169), against the
// seeded database as the APP role. Every test runs in a transaction that is rolled back. The services' use of it is in
// payroll-approve-service.test.ts, the rebuild in pay-build.test.ts.
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { CLEAR_0168, DOWN_0168, REAPPLY_0168, ROLLBACK_0168, UP_0168 } from "./rollback-0168";
import { DOWN_0169, REAPPLY_0169, ROLLBACK_0169, UP_0169 } from "./rollback-0169";
import { REAPPLY_0170, ROLLBACK_0170 } from "./rollback-0170";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const [T1, T2] = A.records.schedule.teachers.map((t) => t.id);
const hrUser = A.users.find((u) => u.role === "hr")!;
const HR = { tenantId: A.id, userId: hrUser.id, role: "hr" as const, branchIds: A.branches.map((b) => b.id) };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    HR,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T,>(tx: Tx, q: SQL): Promise<T[]> => (await tx.execute(q)) as unknown as T[];
/** Runs `q` in a savepoint: null when it passes, else the database error's code and constraint. */
async function fails(tx: Tx, q: SQL): Promise<{ code?: string; constraint?: string } | null> {
  try {
    await tx.transaction((sp) => sp.execute(q));
    return null;
  } catch (e) {
    const c = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string };
    return { code: c.code, constraint: c.constraint_name };
  }
}

/** A calculated November: teacher 1 and teacher 2 have a draft part at branch 1. */
async function november(tx: Tx) {
  const [p] = await rows<{ id: string }>(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`);
  const built = await rows<{ statement_id: string; branch_id: string; teacher_id: string; version: number }>(
    tx,
    sql`select statement_id, branch_id, teacher_id, version from app_pay_build_statements(${p.id}::uuid)`,
  );
  const part = (t: string) => built.find((b) => b.teacher_id === t && b.branch_id === B1)!;
  return { t1: part(T1), t2: part(T2) };
}
const versionOf = async (tx: Tx, id: string) => (await rows<{ version: number }>(tx, sql`select version from pay_statement where id = ${id}`))[0].version;
const approve = (id: string, version: number) => sql`select * from app_pay_approve_statements(array[${id}]::uuid[], array[${version}]::integer[])`;
const addAdjustment = (statementId: string, teacherId: string, n = 1) => sql`
  insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
  select ${A.id}::uuid, ${B1}::uuid, ${statementId}::uuid, ${teacherId}::uuid, 'adjustment', 1000, 'Điều chỉnh (mẫu)' from generate_series(1, ${n}::int)`;
const dropOneSession = (statementId: string) => sql`
  delete from pay_statement_line where id = (select id from pay_statement_line where statement_id = ${statementId} and kind = 'session' order by id limit 1)`;

describe("a line change outside a rebuild makes the approver's version stale (AC1)", () => {
  it("deleting a session line directly: the old version is refused, the new one approves", async () => {
    const r = await inRollback(async (tx) => {
      const { t1 } = await november(tx);
      await tx.execute(dropOneSession(t1.statement_id));
      const after = await versionOf(tx, t1.statement_id);
      return { t1, after, stale: await fails(tx, approve(t1.statement_id, t1.version)), fresh: await fails(tx, approve(t1.statement_id, after)) };
    });
    expect(r.after).toBe(r.t1.version + 1);
    expect(r.stale).toEqual({ code: "40001", constraint: "pay_statement_version_stale" });
    expect(r.fresh).toBeNull();
  });

  it("inserting a line directly does the same", async () => {
    const r = await inRollback(async (tx) => {
      const { t1 } = await november(tx);
      await tx.execute(addAdjustment(t1.statement_id, T1));
      return { t1, after: await versionOf(tx, t1.statement_id), stale: await fails(tx, approve(t1.statement_id, t1.version)) };
    });
    expect(r.after).toBe(r.t1.version + 1);
    expect(r.stale).toMatchObject({ code: "40001", constraint: "pay_statement_version_stale" });
  });

  it("raises each touched statement once per SQL statement, and no other; nothing changed, nothing raised", async () => {
    const r = await inRollback(async (tx) => {
      const { t1, t2 } = await november(tx);
      await tx.execute(addAdjustment(t1.statement_id, T1, 3));
      const several = [await versionOf(tx, t1.statement_id), await versionOf(tx, t2.statement_id)];
      await tx.execute(sql`delete from pay_statement_line where statement_id in (${t1.statement_id}::uuid, ${t2.statement_id}::uuid) and kind = 'session'`);
      const both = [await versionOf(tx, t1.statement_id), await versionOf(tx, t2.statement_id)];
      await tx.execute(sql`delete from pay_statement_line where statement_id = ${t2.statement_id} and kind = 'session'`);
      return { t1, t2, several, both, none: await versionOf(tx, t2.statement_id) };
    });
    expect(r.several).toEqual([r.t1.version + 1, r.t2.version]);
    expect(r.both).toEqual([r.t1.version + 2, r.t2.version + 1]);
    expect(r.none).toBe(r.t2.version + 1);
  });

  it("discarding a draft still removes its lines with it; an approved statement's lines still never change", async () => {
    const r = await inRollback(async (tx) => {
      const { t1, t2 } = await november(tx);
      const discard = await fails(tx, sql`delete from pay_statement where id = ${t2.statement_id}`);
      const [left] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement_line where statement_id = ${t2.statement_id}`);
      await tx.execute(approve(t1.statement_id, t1.version));
      const added = await fails(tx, addAdjustment(t1.statement_id, T1));
      await tx.execute(dropOneSession(t1.statement_id)); // row security hides it: no row deleted
      return { t1, discard, left: left.n, added, version: await versionOf(tx, t1.statement_id) };
    });
    expect(r.discard).toBeNull();
    expect(r.left).toBe(0);
    expect(r.added).toMatchObject({ code: "23514", constraint: "pay_statement_line_locked" });
    expect(r.version).toBe(r.t1.version + 1); // the approval only
  });

  it("the trigger function runs as the caller, with a pinned search path, and the app role cannot call it", async () => {
    const [f] = await inRollback((tx) =>
      rows<Record<string, unknown>>(
        tx,
        sql`select prosecdef, proconfig::text as config, has_function_privilege('iem_app', oid, 'EXECUTE') as callable
            from pg_proc where proname = 'pay_statement_line_bump_version'`,
      ),
    );
    expect(f).toMatchObject({ prosecdef: false, callable: false });
    expect(f.config).toContain("search_path=pg_catalog, public, pg_temp");
  });
});

describe("rollback of 0169 (drizzle/down/0169_pay_statement_line_version.sql)", () => {
  it("removes the triggers and their function; the up file brings them back", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) => {
      const [r] = await tx`select (select count(*)::int from pg_trigger where tgrelid = 'pay_statement_line'::regclass and tgname like 'pay_statement_line_%_version') as triggers,
                                  (select count(*)::int from pg_proc where proname = 'pay_statement_line_bump_version') as functions`;
      return [r.triggers, r.functions];
    };
    let out: unknown[] = [];
    try {
      await s
        .begin(async (tx) => {
          const before = await state(tx);
          await tx.unsafe(ROLLBACK_0169);
          const down = await state(tx);
          await tx.unsafe(REAPPLY_0169);
          out = [before, down, await state(tx)];
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out).toEqual([[2, 1], [0, 0], [2, 1]]);
  });

  it("is chained newest first", () => {
    expect(ROLLBACK_0169).toBe(`${ROLLBACK_0170}\n${DOWN_0169}`);
    expect(REAPPLY_0169).toBe(`${UP_0169}\n${REAPPLY_0170}`);
    expect(ROLLBACK_0168).toBe(`${ROLLBACK_0169}\n${CLEAR_0168}\n${DOWN_0168}`);
    expect(REAPPLY_0168).toBe(`${UP_0168}\n${REAPPLY_0169}`);
  });
});
