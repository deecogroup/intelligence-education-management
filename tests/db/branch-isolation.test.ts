// Branch isolation at the database layer (issue #7 AC4). Tables are discovered from the catalog
// (tests/db/catalog.ts), so a later table with branch_id is covered without editing this file:
// it must either use the branch-scoped policy or be listed, with a reason, as tenant-wide.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import {
  branchScopedTables,
  branchTablesWithoutBranchPolicy,
  tablesWithBranchColumn,
  TENANT_WIDE_BRANCH_TABLES,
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

  it("a new table with branch_id but only the tenant policy makes the check fail", async () => {
    let missing: string[] = [];
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`create table iso_branch_probe (id uuid primary key, tenant_id uuid not null, branch_id uuid not null)`);
        await tx.execute(sql`alter table iso_branch_probe enable row level security`);
        await tx.execute(sql`alter table iso_branch_probe force row level security`);
        await tx.execute(sql`create policy tenant_isolation on iso_branch_probe using (tenant_id = app_current_tenant_id())`);
        missing = await branchTablesWithoutBranchPolicy(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(missing).toEqual(["iso_branch_probe"]);
  });
});

describe("a user restricted to some branches reads no row of another branch", () => {
  it("an owner context narrowed to one branch sees none of the other branch's rows, in every branch-scoped table", async () => {
    for (const t of [A, B]) {
      const all = await countByBranch(userCtx(t, "owner"), scoped);
      for (const table of scoped) {
        // Every table has seed rows, so one of the two narrowed contexts below excludes some.
        expect(all[table].mine, `${t.subdomain} ${table} needs seed rows`).toBeGreaterThan(0);
      }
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
    let message = "";
    try {
      await withTenant(
        bm,
        (tx) => tx.execute(sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${otherBranch}, 'Phòng thử', 10)`),
        app.db,
      );
    } catch (e) {
      const err = e as { message: string; cause?: { message?: string } };
      message = err.cause?.message ?? err.message;
    }
    expect(message).toMatch(/row-level security/);
  });
});
