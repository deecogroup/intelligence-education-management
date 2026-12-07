// Tenant-isolation and RLS suite (issue #3). Runs as the APP role unless stated otherwise.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { auditLog, branch } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
/** Platform tables that carry tenant_id but deliberately have no RLS (architecture.md). */
const NO_RLS_ALLOWLIST = ["tenant_domain"];

const ctxFor = (t: typeof A): RequestContext => {
  const owner = t.users.find((u) => u.role === "owner")!;
  return {
    tenantId: t.id,
    userId: owner.id,
    role: "owner",
    branchIds: t.branches.map((b) => b.id),
  };
};

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
let tenantTables: string[] = [];

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/** Tables with RLS-protected tenant data: every public table with tenant_id, plus `tenant`. */
async function listTenantTables(db: Db): Promise<string[]> {
  const r = await rows<{ table_name: string }>(
    db,
    sql`select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'tenant_id'
        order by table_name`,
  );
  return ["tenant", ...r.map((x) => x.table_name).filter((t) => !NO_RLS_ALLOWLIST.includes(t))];
}

/** Await a failing query and return the PostgreSQL error message (drizzle wraps it in `cause`). */
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
}

const tenantCol = (table: string) => sql.identifier(table === "tenant" ? "id" : "tenant_id");

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  tenantTables = await listTenantTables(owner.db);
});

afterAll(async () => {
  await app?.close();
  await owner?.close();
});

describe("schema", () => {
  it("has the v1 tables, each with tenant_id (tenant itself is the root)", () => {
    expect(tenantTables).toEqual(
      expect.arrayContaining([
        "tenant",
        "branch",
        "app_user",
        "user_branch",
        "audit_log",
        "tenant_setting",
      ]),
    );
  });

  it("enables AND forces row-level security on every tenant-owned table", async () => {
    const r = await rows<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      owner.db,
      sql`select relname, relrowsecurity, relforcerowsecurity from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    );
    for (const table of tenantTables) {
      const row = r.find((x) => x.relname === table);
      expect(row, table).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  it("has tenant_id NOT NULL everywhere and an index led by tenant_id on every tenant table", async () => {
    const nullable = await rows<{ table_name: string }>(
      owner.db,
      sql`select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'tenant_id' and is_nullable = 'YES'`,
    );
    expect(nullable).toEqual([]);
    const idx = await rows<{ tablename: string; indexdef: string }>(
      owner.db,
      sql`select tablename, indexdef from pg_indexes where schemaname = 'public'`,
    );
    for (const table of tenantTables.filter((t) => t !== "tenant")) {
      const led = idx.some(
        (i) => i.tablename === table && /\(tenant_id[,)]/.test(i.indexdef.replace(/"/g, "")),
      );
      expect(led, `${table} needs an index starting with tenant_id`).toBe(true);
    }
  });
});

describe("app role cannot bypass RLS", () => {
  it("is not superuser, has no BYPASSRLS and owns no tables", async () => {
    const [me] = await rows<{ rolsuper: boolean; rolbypassrls: boolean; owned: number }>(
      app.db,
      sql`select r.rolsuper, r.rolbypassrls,
            (select count(*)::int from pg_class c where c.relowner = r.oid) as owned
          from pg_roles r where r.rolname = current_user`,
    );
    expect(me).toEqual({ rolsuper: false, rolbypassrls: false, owned: 0 });
  });

  it("the migration owner role does not bypass RLS either", async () => {
    const [me] = await rows<{ rolsuper: boolean; rolbypassrls: boolean }>(
      owner.db,
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(me).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("cannot turn row security off", async () => {
    const message = await pgError(
      app.db.transaction(async (tx) => {
        await tx.execute(sql`set local row_security = off`);
        await tx.execute(sql`select count(*) from app_user`);
      }),
    );
    expect(message).toMatch(/row-level security/);
  });

  it("cannot disable RLS, drop policies or assume the owner role", async () => {
    const attempts = [
      sql`alter table app_user disable row level security`,
      sql`alter table app_user no force row level security`,
      sql`drop policy tenant_isolation on app_user`,
    ];
    for (const q of attempts) {
      expect(await pgError(app.db.execute(q))).toMatch(/must be owner/);
    }
    expect(await pgError(app.db.execute(sql`set role iem_owner`))).toMatch(/permission denied/);
  });
});

describe("no tenant context, no rows", () => {
  for (const who of ["app", "owner"] as const) {
    it(`returns zero rows from every tenant-owned table (${who} role)`, async () => {
      const db = who === "app" ? app.db : owner.db;
      for (const table of tenantTables) {
        const [{ n }] = await rows<{ n: number }>(
          db,
          sql`select count(*)::int as n from ${sql.identifier(table)}`,
        );
        expect(n, table).toBe(0);
      }
    });
  }

  it("clears the context when the withTenant transaction ends (same pooled connection)", async () => {
    const inside = await withTenant(ctxFor(A), (tx) =>
      rows<{ n: number }>(tx, sql`select count(*)::int as n from app_user`),
      app.db,
    );
    expect(inside[0].n).toBe(A.users.length);
    const [after] = await rows<{ n: number; t: string | null }>(
      app.db,
      sql`select count(*)::int as n, current_setting('app.tenant_id', true) as t from app_user`,
    );
    expect(after.n).toBe(0);
    expect(after.t ?? "").toBe("");
  });

  it("rejects writes without context", async () => {
    const message = await pgError(
      app.db.insert(branch).values({ tenantId: A.id, code: "X1", name: "Không ngữ cảnh" }),
    );
    expect(message).toMatch(/row-level security/);
  });
});

describe("withTenant sets the request context for the transaction only", () => {
  it("exposes tenant, user, role and branch ids to SQL", async () => {
    const ctx = ctxFor(A);
    const [r] = await withTenant(
      ctx,
      (tx) =>
        rows<{ t: string; u: string; r: string; b: string[] }>(
          tx,
          sql`select app_current_tenant_id() as t, app_current_user_id() as u,
                app_current_role() as r, app_current_branch_ids()::text[] as b`,
        ),
      app.db,
    );
    expect(r).toEqual({ t: ctx.tenantId, u: ctx.userId, r: "owner", b: ctx.branchIds });
  });
});

describe("cross-tenant isolation", () => {
  for (const [me, other] of [
    [A, B],
    [B, A],
  ] as const) {
    it(`${me.subdomain} sees its own rows and none of ${other.subdomain}'s in every table`, async () => {
      await withTenant(
        ctxFor(me),
        async (tx) => {
          for (const table of tenantTables) {
            const [r] = await rows<{ mine: number; others: number }>(
              tx,
              sql`select count(*) filter (where ${tenantCol(table)} = ${me.id})::int as mine,
                         count(*) filter (where ${tenantCol(table)} <> ${me.id})::int as others
                  from ${sql.identifier(table)}`,
            );
            expect(r.others, table).toBe(0);
            expect(r.mine, `${table} should have seed rows`).toBeGreaterThan(0);
          }
          // Lookups by the other tenant's primary keys find nothing.
          const [byId] = await rows<{ n: number }>(
            tx,
            sql`select count(*)::int as n from app_user where id = ${other.users[0].id}`,
          );
          expect(byId.n).toBe(0);
        },
        app.db,
      );
    });
  }

  it("cannot insert rows for another tenant", async () => {
    const message = await pgError(
      withTenant(
        ctxFor(A),
        (tx) => tx.insert(branch).values({ tenantId: B.id, code: "X2", name: "Sai trung tâm" }),
        app.db,
      ),
    );
    expect(message).toMatch(/row-level security/);
  });

  it("cannot move a row to another tenant or touch another tenant's rows", async () => {
    const message = await pgError(
      withTenant(
        ctxFor(A),
        (tx) =>
          tx.execute(sql`update branch set tenant_id = ${B.id} where id = ${A.branches[0].id}`),
        app.db,
      ),
    );
    expect(message).toMatch(/row-level security/);
    const touched = await withTenant(
      ctxFor(A),
      async (tx) => {
        const u = await rows<{ id: string }>(
          tx,
          sql`update branch set name = 'x' where tenant_id = ${B.id} returning id`,
        );
        const d = await rows<{ id: string }>(
          tx,
          sql`delete from app_user where tenant_id = ${B.id} returning id`,
        );
        return u.length + d.length;
      },
      app.db,
    );
    expect(touched).toBe(0);
  });

  it("cannot link a user to another tenant's branch (composite foreign key)", async () => {
    const message = await pgError(
      withTenant(
        ctxFor(A),
        (tx) =>
          tx.execute(
            sql`insert into user_branch (tenant_id, user_id, branch_id)
                values (${A.id}, ${A.users[1].id}, ${B.branches[0].id})`,
          ),
        app.db,
      ),
    );
    expect(message).toMatch(/foreign key/);
  });
});

describe("audit_log is append-only for the app role", () => {
  it("allows INSERT and SELECT within the tenant", async () => {
    const ctx = ctxFor(A);
    const n = await withTenant(
      ctx,
      async (tx) => {
        await tx.insert(auditLog).values({
          tenantId: A.id,
          actorUserId: ctx.userId,
          action: "test.inserted",
          entityType: "test",
        });
        const r = await rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from audit_log where action = 'test.inserted'`,
        );
        return r[0].n;
      },
      app.db,
    );
    expect(n).toBeGreaterThan(0);
  });

  it("denies UPDATE and DELETE", async () => {
    for (const q of [
      sql`update audit_log set action = 'x'`,
      sql`delete from audit_log`,
      sql`truncate audit_log`,
    ]) {
      const message = await pgError(withTenant(ctxFor(A), (tx) => tx.execute(q), app.db));
      expect(message).toMatch(/permission denied/);
    }
  });
});

describe("tenant_domain directory", () => {
  it("resolves a subdomain without tenant context but is read-only for the app", async () => {
    const r = await rows<{ tenant_id: string }>(
      app.db,
      sql`select tenant_id from tenant_domain where subdomain = ${A.subdomain}`,
    );
    expect(r).toEqual([{ tenant_id: A.id }]);
    const message = await pgError(
      app.db.execute(sql`insert into tenant_domain (subdomain, tenant_id) values ('x', ${A.id})`),
    );
    expect(message).toMatch(/permission denied/);
  });
});
