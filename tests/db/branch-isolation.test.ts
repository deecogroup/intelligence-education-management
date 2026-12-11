// Branch isolation at the database layer (issue #7 AC4). Tables are discovered from the catalog
// (tests/db/catalog.ts), so a later table with branch_id is covered without editing this file:
// it must either use the branch-scoped policy or be listed, with a reason, as tenant-wide.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import {
  BRANCHLESS_PERMISSIVE_POLICIES,
  branchCheckedWriteGaps,
  branchScopedTables,
  branchTablesWithoutBranchPolicy,
  carriesBranch,
  leakyBranchPolicies,
  staleBranchlessAllowlist,
  tablesWithBranchColumn,
  TENANT_WIDE_BRANCH_TABLES,
  topLevelConjuncts,
} from "./catalog";

const [A, B] = SEED_TENANTS;

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
let scoped: string[] = [];

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

const user = (t: typeof A, role: string) => t.users.find((u) => u.role === role)!;
const userCtx = (t: typeof A, role: string): RequestContext => {
  const u = user(t, role);
  return { tenantId: t.id, userId: u.id, role: u.role, branchIds: u.role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};

type Counts = { mine: number; others: number };

/** Rows of `table` in the user's branches and outside them, as seen in `ctx`. */
async function countByBranch(ctx: RequestContext, tables: string[]): Promise<Record<string, Counts>> {
  return withTenant(
    ctx,
    async (tx) => {
      const out: Record<string, Counts> = {};
      const mine = `{${ctx.branchIds.join(",")}}`;
      for (const table of tables) {
        const [r] = await rows<Counts>(
          tx,
          sql`select count(*) filter (where branch_id = any(${mine}::uuid[]))::int as mine,
                     count(*) filter (where branch_id is null or not (branch_id = any(${mine}::uuid[])))::int as others
              from ${sql.identifier(table)}`,
        );
        out[table] = r;
      }
      return out;
    },
    app.db,
  );
}

/** Distinct branches (sorted ids) with rows in each table, as seen in `ctx`. */
async function branchesWithRows(ctx: RequestContext, tables: string[]): Promise<Record<string, string[]>> {
  return withTenant(
    ctx,
    async (tx) => {
      const out: Record<string, string[]> = {};
      for (const table of tables) {
        const r = await rows<{ branch_id: string }>(
          tx,
          sql`select distinct branch_id::text from ${sql.identifier(table)} where branch_id is not null order by 1`,
        );
        out[table] = r.map((x) => x.branch_id).sort();
      }
      return out;
    },
    app.db,
  );
}

class Rollback extends Error {}

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  scoped = await branchScopedTables(owner.db);
});

afterAll(async () => {
  await app?.close();
  await owner?.close();
});

describe("catalog: every table with branch_id is branch-scoped or knowingly tenant-wide", () => {
  it("finds the branch-scoped tables of the schema", () => {
    expect(scoped).toEqual(expect.arrayContaining(["student", "enrolment", "class", "class_session", "import_job", "room"]));
  });

  it("has no table with branch_id that lacks the branch policy (allowlist aside)", async () => {
    expect(await branchTablesWithoutBranchPolicy(owner.db)).toEqual([]);
  });

  it("keeps the tenant-wide allowlist current (every entry still exists and is not branch-scoped)", async () => {
    const withBranch = await tablesWithBranchColumn(owner.db);
    for (const table of Object.keys(TENANT_WIDE_BRANCH_TABLES)) {
      expect(withBranch, table).toContain(table);
      expect(scoped, table).not.toContain(table);
    }
  });

  it("every permissive policy on a branch-scoped table carries the branch predicate (documented exceptions aside)", async () => {
    expect(await leakyBranchPolicies(owner.db)).toEqual([]);
    expect(await staleBranchlessAllowlist(owner.db)).toEqual([]);
    for (const [key, entry] of Object.entries(BRANCHLESS_PERMISSIVE_POLICIES)) {
      expect(entry.roles, `${key} must never apply to the app role`).not.toContain("iem_app");
      expect(entry.roles, key).not.toContain("public");
      expect(entry.reason.length, key).toBeGreaterThan(20);
    }
  });

  it("tenant-wide tables whose reason says 'writes are branch-checked' have a branch-checking write policy", async () => {
    expect(await branchCheckedWriteGaps(owner.db)).toEqual([]);
    for (const [table, entry] of Object.entries(TENANT_WIDE_BRANCH_TABLES)) {
      expect(entry.branchCheckedWrites, `${table}: the reason claims branch-checked writes`).toBe(/branch-checked/.test(entry.reason));
    }
  });

  it("the portal sign-in policy gives the app role nothing: an anonymous app context reads no student", async () => {
    const count = (db: Db) =>
      withTenant(anonymousContext(A.id), async (tx) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from student`))[0].n, db);
    expect(await count(app.db)).toBe(0);
    // Control: the definer role (iem_owner) does read the tenant's students in that context.
    expect(await count(owner.db)).toBe(A.records.students.length);
  });

  /** Runs `setup` on a throwaway probe table in a rolled-back transaction and returns the checks' results. */
  async function probe(setup: string[]): Promise<{ missing: string[]; leaky: string[]; gaps: string[] }> {
    let out = { missing: [] as string[], leaky: [] as string[], gaps: [] as string[] };
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`create table iso_branch_probe (id uuid primary key, tenant_id uuid not null, branch_id uuid not null)`);
        await tx.execute(sql`alter table iso_branch_probe enable row level security`);
        await tx.execute(sql`alter table iso_branch_probe force row level security`);
        for (const statement of setup) await tx.execute(sql.raw(statement));
        out = { missing: await branchTablesWithoutBranchPolicy(tx), leaky: await leakyBranchPolicies(tx), gaps: await branchCheckedWriteGaps(tx) };
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    return out;
  }

  const BRANCH_POLICY =
    "create policy tenant_branch_isolation on iso_branch_probe using (tenant_id = app_current_tenant_id() and app_branch_allowed(branch_id)) with check (tenant_id = app_current_tenant_id() and app_branch_allowed(branch_id))";

  it("probe: a branch-scoped table passes the check (control)", async () => {
    const r = await probe([BRANCH_POLICY]);
    expect(r.missing).toEqual([]);
    expect(r.leaky).toEqual([]);
  });

  it("probe: a new table with branch_id but only the tenant policy makes the check fail", async () => {
    const r = await probe(["create policy tenant_isolation on iso_branch_probe using (tenant_id = app_current_tenant_id())"]);
    expect(r.missing).toEqual(["iso_branch_probe"]);
    expect(r.leaky).toEqual(["iso_branch_probe.tenant_isolation"]);
  });

  it("probe: an extra tenant-only permissive SELECT policy next to the branch policy makes the check fail", async () => {
    const r = await probe([
      BRANCH_POLICY,
      "create policy probe_tenant_read on iso_branch_probe for select using (tenant_id = app_current_tenant_id())",
    ]);
    expect(r.missing).toEqual(["iso_branch_probe"]);
    expect(r.leaky).toEqual(["iso_branch_probe.probe_tenant_read"]);
  });

  it("probe: an extra permissive INSERT policy whose WITH CHECK lacks the branch makes the check fail", async () => {
    const r = await probe([
      BRANCH_POLICY,
      "create policy probe_tenant_insert on iso_branch_probe for insert with check (tenant_id = app_current_tenant_id())",
    ]);
    expect(r.missing).toEqual(["iso_branch_probe"]);
    expect(r.leaky).toEqual(["iso_branch_probe.probe_tenant_insert"]);
  });

  // Issue #70: the predicates must be ANDed at the top level; finding both names is not enough.
  it("probe: a branch policy written as tenant check OR branch check makes the check fail", async () => {
    const r = await probe([
      "create policy tenant_branch_isolation on iso_branch_probe using (tenant_id = app_current_tenant_id() or app_branch_allowed(branch_id)) with check (tenant_id = app_current_tenant_id() or app_branch_allowed(branch_id))",
    ]);
    expect(r.missing).toEqual(["iso_branch_probe"]);
    expect(r.leaky).toEqual(["iso_branch_probe.tenant_branch_isolation"]);
  });

  it("probe: an OR only in WITH CHECK, or an OR around the whole AND, makes the check fail", async () => {
    const orCheck = await probe([
      "create policy tenant_branch_isolation on iso_branch_probe using (tenant_id = app_current_tenant_id() and app_branch_allowed(branch_id)) with check (tenant_id = app_current_tenant_id() or app_branch_allowed(branch_id))",
    ]);
    expect(orCheck.leaky).toEqual(["iso_branch_probe.tenant_branch_isolation"]);
    const orAround = await probe([
      "create policy tenant_branch_isolation on iso_branch_probe using ((tenant_id = app_current_tenant_id() and app_branch_allowed(branch_id)) or branch_id is not null)",
    ]);
    expect(orAround.leaky).toEqual(["iso_branch_probe.tenant_branch_isolation"]);
  });

  it("probe: an extra AND condition next to tenant and branch still passes (it only narrows)", async () => {
    const r = await probe([
      "create policy tenant_branch_isolation on iso_branch_probe using (tenant_id = app_current_tenant_id() and app_branch_allowed(branch_id) and app_current_role() <> 'teacher')",
    ]);
    expect(r.missing).toEqual([]);
    expect(r.leaky).toEqual([]);
  });

  it("probe: a policy named like an allowlisted one but on another table, or for the app role, is not excused", async () => {
    const r = await probe([
      BRANCH_POLICY,
      "create policy student_portal_sign_in on iso_branch_probe for select to iem_app using (tenant_id = app_current_tenant_id() and app_current_actor_type() = 'anonymous')",
    ]);
    expect(r.missing).toEqual(["iso_branch_probe"]);
  });

  it("probe: dropping the branch check from a tenant-wide table's write policy is reported", async () => {
    let gaps: string[] = [];
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`alter policy holiday_write_insert on holiday with check (app_current_role() = 'owner')`);
        gaps = await branchCheckedWriteGaps(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(gaps).toEqual(["holiday.INSERT"]);
  });

  it("probe: a write policy whose branch check is weakened with OR true is reported", async () => {
    let gaps: string[] = [];
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`alter policy holiday_write_insert on holiday with check (app_branch_allowed(branch_id) or true)`);
        gaps = await branchCheckedWriteGaps(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(gaps).toEqual(["holiday.INSERT"]);
  });
});

describe("a user restricted to some branches reads no row of another branch", () => {
  it("an owner context narrowed to one branch sees none of the other branch's rows, in every branch-scoped table", async () => {
    for (const t of [A, B]) {
      // Every table has seed rows in at least two branches, so each narrowed context below
      // has rows of another branch to hide (otherwise "others = 0" would prove nothing).
      const spread = await branchesWithRows(userCtx(t, "owner"), scoped);
      for (const table of scoped) {
        expect(spread[table], `${t.subdomain} ${table} needs seed rows in every branch`).toEqual(t.branches.map((b) => b.id).sort());
      }
      expect(t.branches.length).toBeGreaterThanOrEqual(2);
      for (const b of t.branches) {
        // Owner role with one branch: only the branch policy filters (no role restriction).
        const narrowed = await countByBranch({ ...userCtx(t, "owner"), branchIds: [b.id] }, scoped);
        for (const table of scoped) expect(narrowed[table].others, `${t.subdomain} ${table} (${b.code})`).toBe(0);
      }
    }
  });

  for (const role of ["branch_manager", "sales"] as const) {
    it(`the seeded ${role} (one branch) sees nothing of the other branch in any branch-scoped table`, async () => {
      for (const t of [A, B]) {
        const ctx = userCtx(t, role);
        expect(ctx.branchIds).toHaveLength(1);
        const counts = await countByBranch(ctx, scoped);
        for (const table of scoped) expect(counts[table].others, `${t.subdomain} ${role} ${table}`).toBe(0);
      }
    });
  }

  it("looking up another branch's rows by id finds nothing", async () => {
    // The seeded import job lives in branch 1; sales works in branch 2 only.
    const sales = userCtx(A, "sales");
    const job = A.records.importJob.job;
    expect(sales.branchIds).not.toContain(job.branchId);
    const otherStudent = A.records.students.find((s) => !sales.branchIds.includes(s.branchId))!;
    const [r] = await withTenant(
      sales,
      (tx) =>
        rows<{ jobs: number; students: number }>(
          tx,
          sql`select (select count(*)::int from import_job where id = ${job.id}) as jobs,
                     (select count(*)::int from student where id = ${otherStudent.id}) as students`,
        ),
      app.db,
    );
    expect(r).toEqual({ jobs: 0, students: 0 });
  });

  it("cannot write a row into a branch outside the list", async () => {
    const bm = userCtx(A, "branch_manager");
    const otherBranch = A.branches.find((b) => !bm.branchIds.includes(b.id))!.id;
    const r = await attempt(bm, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${otherBranch}, 'Phòng thử', 10)`);
    expect(r.message).toMatch(/row-level security/);
  });
});

type Attempt = { ok: boolean; rows: number; code?: string; message?: string };

/** Runs one statement in `ctx` and always rolls it back; reports success (rows) or the error. */
async function attempt(ctx: RequestContext, statement: ReturnType<typeof sql>): Promise<Attempt> {
  let out: Attempt = { ok: false, rows: 0 };
  try {
    await withTenant(
      ctx,
      async (tx) => {
        const r = await rows<unknown>(tx, statement);
        out = { ok: true, rows: r.length };
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) {
      const err = e as { message: string; cause?: { message?: string; code?: string } };
      out = { ok: false, rows: 0, code: err.cause?.code, message: err.cause?.message ?? err.message };
    }
  }
  return out;
}

const RLS_ERROR = /row-level security/;
/**
 * The statement got past the BEFORE triggers and the RLS WITH CHECK (Postgres checks RLS
 * before constraints): it succeeded, or failed later on a unique key or a foreign key.
 */
const passedRls = (a: Attempt) => a.ok || a.code === "23505" || a.code === "23503";

/** Columns an INSERT may name (generated columns excluded). */
async function insertableColumns(table: string): Promise<string[]> {
  const r = await rows<{ column_name: string }>(
    owner.db,
    sql`select column_name::text from information_schema.columns
        where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER'
          and (identity_generation is null or identity_generation = 'BY DEFAULT')
        order by ordinal_position`,
  );
  return r.map((x) => x.column_name);
}

type Privileges = { insert: boolean; delete: boolean; updatable: string[] };

/** What the app role (the DATABASE_URL user) may do on `table`: some tables are append-only. */
async function appPrivileges(table: string): Promise<Privileges> {
  const [p] = await rows<{ insert: boolean; delete: boolean; updatable: string[] }>(
    app.db,
    sql`select has_table_privilege(${table}, 'INSERT') as insert, has_table_privilege(${table}, 'DELETE') as delete,
               coalesce(array_agg(column_name::text order by ordinal_position)
                 filter (where has_column_privilege(${table}, column_name, 'UPDATE') and is_generated = 'NEVER'), '{}') as updatable
        from information_schema.columns where table_schema = 'public' and table_name = ${table}`,
  );
  return p;
}

const PRIVILEGE_ERROR = "42501";

// class_session_guard refuses a teacher who does not teach at the target branch BEFORE row-level
// security gets to check the row. That says nothing about RLS, and which sessions have such a
// teacher (seed: the part-time teachers) varies with the heap order other tests and e2e runs leave
// behind, so a row refused this way is skipped and the next candidate row is tried.
const GUARD_FIRST = /does not teach at this branch/;
// A student changes branch only inside app_transfer_enrolment (0067, #273): the app role is refused
// every move by student_branch_transfer_only, before row-level security; that refusal is the check.
const BRANCH_FIXED = /a student changes branch only by a branch transfer/;

/** INSERT ... SELECT copying the row at `ctid` with its branch_id replaced by `branchId`. */
function copyInto(table: string, columns: string[], ctid: string, branchId: string) {
  const list = sql.join(columns.map((c) => sql.identifier(c)), sql`, `);
  const values = sql.join(
    columns.map((c) => (c === "branch_id" ? sql`${branchId}::uuid` : sql.identifier(c))),
    sql`, `,
  );
  return sql`insert into ${sql.identifier(table)} (${list}) select ${values} from ${sql.identifier(table)} where ctid = ${ctid}::tid returning 1`;
}

const moveTo = (table: string, ctid: string, branchId: string) =>
  sql`update ${sql.identifier(table)} set branch_id = ${branchId}::uuid where ctid = ${ctid}::tid returning 1`;

// ADR 0006 §6.2: in every branch-scoped table, a user limited to one branch can neither
// insert a row into another branch, move one of its rows into another branch, nor update or
// delete another branch's rows. Each refusal is paired with a control (same statement in the
// user's own branch) that gets past RLS, so the refusal is the branch policy's doing.
describe("a user restricted to one branch cannot write into another branch, in any branch-scoped table", () => {
  for (const t of [A, B]) {
    it(`${t.subdomain}: insert, move into, update and delete across branches are refused`, async () => {
      const proven = { insert: new Set<string>(), move: new Set<string>() };
      const failures: string[] = [];
      for (const table of scoped) {
        const columns = await insertableColumns(table);
        const may = await appPrivileges(table);
        for (const own of t.branches) {
          const other = t.branches.find((b) => b.id !== own.id)!;
          const ctx = { ...userCtx(t, "owner"), branchIds: [own.id] };
          const label = `${table} (${own.code} -> ${other.code})`;
          const refusedByGrant = (a: Attempt, what: string) => {
            if (a.ok || a.code !== PRIVILEGE_ERROR) failures.push(`${label}: ${what} should be refused by the grants ${JSON.stringify(a)}`);
          };

          // Rows of the other branch can be neither updated nor deleted (they are invisible).
          const anyColumn = may.updatable[0] ?? "branch_id";
          const upd = await attempt(
            ctx,
            sql`update ${sql.identifier(table)} set ${sql.identifier(anyColumn)} = ${sql.identifier(anyColumn)} where branch_id = ${other.id}::uuid returning 1`,
          );
          if (may.updatable.length === 0) refusedByGrant(upd, "update (append-only table)");
          else if (!upd.ok || upd.rows !== 0) failures.push(`${label}: update of the other branch's rows ${JSON.stringify(upd)}`);
          const del = await attempt(ctx, sql`delete from ${sql.identifier(table)} where branch_id = ${other.id}::uuid returning 1`);
          if (!may.delete) refusedByGrant(del, "delete");
          else if (!del.ok || del.rows !== 0) failures.push(`${label}: delete of the other branch's rows ${JSON.stringify(del)}`);

          const candidates = await withTenant(
            ctx,
            (tx) => rows<{ ctid: string }>(tx, sql`select ctid::text from ${sql.identifier(table)} where branch_id = ${own.id}::uuid limit 100`),
            app.db,
          );
          for (const { ctid } of candidates) {
            if (!proven.insert.has(table)) {
              if (!may.insert) {
                refusedByGrant(await attempt(ctx, copyInto(table, columns, ctid, other.id)), "insert");
                proven.insert.add(table);
              } else if (passedRls(await attempt(ctx, copyInto(table, columns, ctid, own.id)))) {
                const denied = await attempt(ctx, copyInto(table, columns, ctid, other.id));
                if (!GUARD_FIRST.test(denied.message ?? "")) {
                  if (denied.ok || !RLS_ERROR.test(denied.message ?? "")) failures.push(`${label}: insert into the other branch ${JSON.stringify(denied)}`);
                  proven.insert.add(table);
                }
              }
            }
            if (!proven.move.has(table)) {
              if (!may.updatable.includes("branch_id")) {
                // branch_id cannot be changed at all by the app role (column grants).
                refusedByGrant(await attempt(ctx, moveTo(table, ctid, other.id)), "moving a row (branch_id not updatable)");
                proven.move.add(table);
              } else {
                const control = await attempt(ctx, moveTo(table, ctid, own.id));
                if (passedRls(control) && control.rows <= 1) {
                  const denied = await attempt(ctx, moveTo(table, ctid, other.id));
                  if (BRANCH_FIXED.test(denied.message ?? "")) {
                    if (table !== "student" || denied.code !== PRIVILEGE_ERROR) failures.push(`${label}: move into the other branch ${JSON.stringify(denied)}`);
                    proven.move.add(table);
                  } else if (!GUARD_FIRST.test(denied.message ?? "")) {
                    if (denied.ok || !RLS_ERROR.test(denied.message ?? "")) failures.push(`${label}: move into the other branch ${JSON.stringify(denied)}`);
                    proven.move.add(table);
                  }
                }
              }
            }
          }
        }
      }
      expect(failures).toEqual([]);
      // Every table had a row whose control got past RLS, so each refusal above was meaningful.
      expect(scoped.filter((x) => !proven.insert.has(x)), "tables without an insert check").toEqual([]);
      expect(scoped.filter((x) => !proven.move.has(x)), "tables without a move check").toEqual([]);
    });
  }
});

// The trigger above refuses every move by the app role before row-level security, so the loop
// never reaches the student row policy's WITH CHECK. Here the trigger is satisfied (the table owner
// with the marker app_transfer_enrolment sets), and the policy alone must still refuse a branch the
// caller does not hold (PR 276 review).
describe("student: the row policy still refuses a move into another branch once the trigger lets it through", () => {
  for (const t of [A, B]) {
    it(`${t.subdomain}: owner role with the marker, caller holding one branch -> refused by row-level security; holding both -> moved`, async () => {
      const [own, other] = t.branches;
      type Outcome = { ok: boolean; rows?: number; code?: string; message: string };
      class Undo extends Error {
        constructor(readonly outcome: Outcome) {
          super("undo");
        }
      }
      // Run in a transaction that is always rolled back (the move is never kept).
      const tryMove = (branchIds: string[]): Promise<Outcome> =>
        withTenant(
          { ...userCtx(t, "owner"), branchIds },
          async (tx) => {
            const [s] = await rows<{ id: string }>(tx, sql`select id from student where branch_id = ${own.id}::uuid order by id limit 1`);
            await tx.execute(sql`select set_config('app.student_branch_move', ${s.id}, true)`);
            const out: Outcome = await tx
              .transaction(async (sp) => rows<{ branch_id: string }>(sp, sql`update student set branch_id = ${other.id}::uuid where id = ${s.id}::uuid returning branch_id`))
              .then((r) => ({ ok: true, rows: r.length, message: "" }))
              .catch((e: { cause?: { code?: string; message?: string } }) => ({ ok: false, code: e.cause?.code, message: e.cause?.message ?? "" }));
            throw new Undo(out);
          },
          owner.db,
        ).then(
          () => ({ ok: false, message: "not run" }),
          (e: unknown) => {
            if (e instanceof Undo) return e.outcome;
            throw e;
          },
        );
      const refused = await tryMove([own.id]);
      expect(refused).toMatchObject({ ok: false, code: "42501" });
      expect(refused.message).toMatch(RLS_ERROR);
      const control = await tryMove([own.id, other.id]);
      expect(control).toEqual({ ok: true, rows: 1, message: "" });
    });
  }
});

// The structural check behind carriesBranch (issue #70), on expressions as pg_policies prints them.
describe("carriesBranch: tenant and branch must be operands of the top-level AND", () => {
  const T = "(tenant_id = app_current_tenant_id())";
  const B = "app_branch_allowed(branch_id)";
  it.each([
    [`(${T} AND ${B})`, true],
    [`((${T} AND ${B}) AND (app_current_role() <> 'teacher'::text))`, true],
    [`(${B} AND ${T})`, true],
    [`(${T} OR ${B})`, false],
    [`((${T} AND ${B}) OR (branch_id IS NOT NULL))`, false],
    [`(${T} AND (${B} OR true))`, false],
    [`(${T} AND (note = ' AND app_branch_allowed(branch_id)'::text))`, false],
    [T, false],
    [B, false],
  ])("%s → %s", (expr, expected) => {
    expect(carriesBranch(expr)).toBe(expected);
  });

  it("splits only at the top level and keeps quoted text intact", () => {
    expect(topLevelConjuncts(`((a = 1) AND ((b = 2) OR (c = 3)) AND (d = ') AND ('::text))`)).toEqual([
      "a = 1",
      "(b = 2) OR (c = 3)",
      "d = ') AND ('::text",
    ]);
  });

  it("treats a missing WITH CHECK as covered by USING", () => {
    expect(carriesBranch(null)).toBe(true);
  });
});
