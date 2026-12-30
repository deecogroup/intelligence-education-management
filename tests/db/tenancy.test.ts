// Tenant-isolation and RLS suite (issue #3). Runs as the APP role unless stated otherwise.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { auditLog, branch } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { resolveTenantBySubdomain } from "@/db/resolve-tenant";
import type { RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { seedTenants } from "../../scripts/db/seed-lib.mts";
import { REAPPLY_0184, ROLLBACK_0184 } from "./rollback-0184";
import { listTenantTables, NO_APP_ACCESS, NO_RLS_ALLOWLIST, tablesWithoutForcedRls, tenantTablesWithoutForcedRls } from "./catalog";

const [A, B] = SEED_TENANTS;

/**
 * Sign-in tables that no signed-in context reads (one_time_code; login_attempt, drizzle/0008;
 * code_check_failure, drizzle/0010; portal_link_token, drizzle/0030).
 */
const PRE_SIGN_IN_ONLY = [
  "one_time_code",
  "login_attempt",
  "code_check_failure",
  "portal_link_token",
  // 0114 (#179): read (tenant_id only) by the anonymous actor; written only by their definers.
  "password_reset_token",
  "password_reset_request",
  // 0118 (#77): read (tenant_id only) by the anonymous actor; written only by its definers and triggers.
  "staff_invitation_token",
];

/** Tables only the `system` actor (jobs) reads: no staff context, the owner included, sees a row (0162, 0186, 0187). */
const SYSTEM_ONLY = ["guardian_channel_link", "guardian_link_code", "message_channel_credential"];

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

/** Run `fn` inside withTenant and roll the transaction back, so tests leave the seed intact. */
class Rollback extends Error {}
async function inRolledBackTenant<T>(
  ctx: RequestContext,
  fn: (tx: Tx) => Promise<T>,
  db: Db = app.db,
): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      ctx,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** Run `fn` as the migration owner (DDL allowed) and roll back, so probe tables never persist. */
async function inRolledBackOwnerTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await owner.db.transaction(async (tx) => {
      result = await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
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
        "session",
        "login_attempt",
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

  it("enables AND forces row-level security on EVERY ordinary table in public (allowlist aside)", async () => {
    // Catches a new table that forgot its tenant_id column and so escaped the discovery above.
    expect(await tablesWithoutForcedRls(owner.db)).toEqual(NO_RLS_ALLOWLIST);
    expect(await tenantTablesWithoutForcedRls(owner.db)).toEqual([]);
  });

  // Issue #7 AC2: the checks above are catalog queries, not a hand-written list. Prove it with
  // a throwaway tenant-owned table, created and rolled back inside one owner transaction.
  it("a new tenant-owned table without forced RLS makes the catalog checks fail", async () => {
    const seen = await inRolledBackOwnerTx(async (tx) => {
      await tx.execute(sql`create table iso_probe (id uuid primary key, tenant_id uuid not null)`);
      const noRls = await tenantTablesWithoutForcedRls(tx);
      await tx.execute(sql`alter table iso_probe enable row level security`);
      const enabledOnly = await tenantTablesWithoutForcedRls(tx);
      await tx.execute(sql`alter table iso_probe force row level security`);
      const forced = await tenantTablesWithoutForcedRls(tx);
      return { tables: await listTenantTables(tx), noRls, enabledOnly, forced };
    });
    expect(seen.tables).toContain("iso_probe");
    expect(seen.noRls).toEqual(["iso_probe"]);
    expect(seen.enabledOnly).toEqual(["iso_probe"]);
    expect(seen.forced).toEqual([]);
    // Rolled back: the real schema is unchanged.
    expect(await listTenantTables(owner.db)).not.toContain("iso_probe");
  });

  it("a new table that forgot tenant_id but lacks RLS is caught too", async () => {
    const unforced = await inRolledBackOwnerTx(async (tx) => {
      await tx.execute(sql`create table iso_probe_no_tenant (id uuid primary key)`);
      return tablesWithoutForcedRls(tx);
    });
    expect(unforced).toEqual([...NO_RLS_ALLOWLIST, "iso_probe_no_tenant"].sort());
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
        const query = sql`select count(*)::int as n from ${sql.identifier(table)}`;
        if (who === "app" && NO_APP_ACCESS.includes(table)) {
          expect(await pgError(db.execute(query)), table).toMatch(/permission denied/);
          continue;
        }
        const [{ n }] = await rows<{ n: number }>(db, query);
        expect(n, table).toBe(0);
      }
    });
  }

  it("clears the context when the withTenant transaction ends (same pooled connection)", async () => {
    const inside = await withTenant(ctxFor(A), (tx) =>
      // The seed's active logins (it also holds one invited login without a password, 0118).
      rows<{ n: number }>(tx, sql`select count(*)::int as n from app_user where status = 'active'`),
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

describe("app_branch_allowed()", () => {
  const allowed = (tx: Tx, branchId: string) =>
    rows<{ ok: boolean | null }>(tx, sql`select app_branch_allowed(${branchId}::uuid) as ok`).then(
      (r) => r[0].ok,
    );

  it("is true only for branches in the context's branch_ids", async () => {
    const ctx = { ...ctxFor(A), branchIds: [A.branches[0].id] };
    const r = await withTenant(
      ctx,
      async (tx) => ({
        mine: await allowed(tx, A.branches[0].id),
        sibling: await allowed(tx, A.branches[1].id),
        otherTenant: await allowed(tx, B.branches[0].id),
      }),
      app.db,
    );
    expect(r).toEqual({ mine: true, sibling: false, otherTenant: false });
  });

  it("allows nothing when branch_ids is empty", async () => {
    const ctx = { ...ctxFor(A), branchIds: [] };
    const r = await withTenant(ctx, (tx) => allowed(tx, A.branches[0].id), app.db);
    expect(r === false || r === null).toBe(true);
  });

  it("allows nothing without any context", async () => {
    const [r] = await rows<{ ok: boolean | null }>(
      app.db,
      sql`select app_branch_allowed(${A.branches[0].id}::uuid) as ok`,
    );
    expect(r.ok === false || r.ok === null).toBe(true);
  });
});

describe("tenant row: the app may edit profile and branding only", () => {
  it("denies updating status or id", async () => {
    for (const q of [
      sql`update tenant set status = 'suspended'`,
      sql`update tenant set id = gen_random_uuid()`,
      sql`update tenant set created_at = now()`,
    ]) {
      const message = await pgError(inRolledBackTenant(ctxFor(A), (tx) => tx.execute(q)));
      expect(message).toMatch(/permission denied/);
    }
  });

  it("allows updating the profile columns of its own row only", async () => {
    const r = await inRolledBackTenant(ctxFor(A), async (tx) => ({
      mine: await rows<{ id: string }>(
        tx,
        sql`update tenant set name = 'Trung tâm đổi tên', primary_color = '#123456',
              updated_at = now() returning id`,
      ),
      other: await rows<{ id: string }>(
        tx,
        sql`update tenant set name = 'x' where id = ${B.id} returning id`,
      ),
    }));
    expect(r.mine).toEqual([{ id: A.id }]);
    expect(r.other).toEqual([]);
  });
});

describe("cross-tenant isolation", () => {
  // These tests count seed rows in every tenant table. Other test files delete or consume some of
  // them (sessions, codes, tokens, messages) and the file order is not a contract, so restore the
  // deterministic seed first, as the suite's global setup does (same owner connection, tenant context).
  beforeAll(async () => {
    await seedTenants(owner.db);
    // teacher_contact (0175) has no seed rows: its rollback refuses while contacts exist, and older
    // rollback chains run on the seed. One made-up contact per tenant, removed again below.
    for (const t of [A, B]) {
      await withTenant(
        ctxFor(t),
        (tx) => tx.execute(sql`insert into teacher_contact (tenant_id, teacher_id, phone) values (${t.id}, ${t.records.schedule.teachers[1].id}, '0900000000')`),
        app.db,
      );
      // custom_field_definition (0178, #172): the same (no field exists until an owner adds one).
      await withTenant(ctxFor(t), (tx) => tx.execute(sql`insert into custom_field_definition (tenant_id, label, field_type) values (${t.id}, 'Thử', 'text')`), app.db);
    }
  }, 60_000);
  afterAll(async () => {
    // The app has no DELETE on either table.
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`alter table teacher_contact no force row level security`);
      await tx.execute(sql`delete from teacher_contact`);
      await tx.execute(sql`alter table teacher_contact force row level security`);
      await tx.execute(sql`alter table custom_field_definition no force row level security`);
      await tx.execute(sql`delete from custom_field_definition`);
      await tx.execute(sql`alter table custom_field_definition force row level security`);
    });
  });

  for (const [me, other] of [
    [A, B],
    [B, A],
  ] as const) {
    it(`${me.subdomain} sees its own rows and none of ${other.subdomain}'s in every table`, async () => {
      // Tables closed to signed-in users (sign-in data) are checked in a pre-sign-in context.
      const checks: [RequestContext, string[]][] = [
        [ctxFor(me), tenantTables.filter((t) => !PRE_SIGN_IN_ONLY.includes(t) && !SYSTEM_ONLY.includes(t) && !NO_APP_ACCESS.includes(t))],
        [{ actorType: "system", tenantId: me.id, userId: null, role: null, branchIds: [] }, SYSTEM_ONLY],
        [{ actorType: "anonymous", tenantId: me.id, userId: null, role: null, branchIds: [] }, PRE_SIGN_IN_ONLY],
      ];
      for (const [c, tables] of checks) {
        await withTenant(
          c,
          async (tx) => {
            for (const table of tables) {
              const [r] = await rows<{ mine: number; others: number }>(
                tx,
                sql`select count(*) filter (where ${tenantCol(table)} = ${me.id})::int as mine,
                           count(*) filter (where ${tenantCol(table)} <> ${me.id})::int as others
                    from ${sql.identifier(table)}`,
              );
              expect(r.others, table).toBe(0);
              // The seed has no support visit: only the support login makes one. Both centers' rows: support-access.test.ts.
              if (table !== "support_access") expect(r.mine, `${table} should have seed rows`).toBeGreaterThan(0);
            }
          },
          app.db,
        );
      }
      await withTenant(
        ctxFor(me),
        async (tx) => {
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

describe("optional references are tenant-safe composite foreign keys", () => {
  it("tenant_setting.updated_by cannot point at another tenant's user", async () => {
    const message = await pgError(
      inRolledBackTenant(ctxFor(A), (tx) =>
        tx.execute(
          sql`insert into tenant_setting (tenant_id, key, value, updated_by)
              values (${A.id}, 'test.fk_check', '1'::jsonb, ${B.users[0].id})`,
        ),
      ),
    );
    expect(message).toMatch(/foreign key/);
  });

  it("tenant_setting.updated_by is set to NULL when the user is deleted", async () => {
    const userId = A.users.find((u) => u.role !== "owner")!.id;
    const after = await inRolledBackTenant(ctxFor(A), async (tx) => {
      await tx.execute(
        sql`insert into tenant_setting (tenant_id, key, value, updated_by)
            values (${A.id}, 'test.fk_check', '1'::jsonb, ${userId})`,
      );
      await tx.execute(sql`delete from app_user where id = ${userId}`);
      return rows<{ updated_by: string | null }>(
        tx,
        sql`select updated_by from tenant_setting where key = 'test.fk_check'`,
      );
    });
    expect(after).toEqual([{ updated_by: null }]);
  });

  it("audit_log.branch_id cannot point at another tenant's branch", async () => {
    const message = await pgError(
      inRolledBackTenant(ctxFor(A), (tx) =>
        tx.insert(auditLog).values({
          tenantId: A.id,
          branchId: B.branches[0].id,
          actorType: "system",
          action: "permission.denied",
          entityType: "test_fk_check",
        }),
      ),
    );
    expect(message).toMatch(/foreign key/);
  });

  it("audit_log.branch_id is set to NULL (row kept) when the branch is deleted", async () => {
    const after = await inRolledBackTenant(ctxFor(A), async (tx) => {
      const [b] = await tx
        .insert(branch)
        .values({ tenantId: A.id, code: "TMP1", name: "Chi nhánh tạm" })
        .returning({ id: branch.id });
      await tx.insert(auditLog).values({
        tenantId: A.id,
        branchId: b.id,
        actorType: "system",
        action: "permission.denied",
        entityType: "test_branch_deleted",
      });
      await tx.execute(sql`delete from branch where id = ${b.id}`);
      return rows<{ branch_id: string | null }>(
        tx,
        sql`select branch_id from audit_log where entity_type = 'test_branch_deleted'`,
      );
    });
    expect(after).toEqual([{ branch_id: null }]);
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
          action: "permission.denied",
          entityType: "test_inserted",
        });
        const r = await rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from audit_log where entity_type = 'test_inserted'`,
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

describe("tenant_domain directory is not readable by the app role", () => {
  it("denies SELECT and every write on tenant_domain", async () => {
    for (const q of [
      sql`select tenant_id from tenant_domain where subdomain = ${A.subdomain}`,
      sql`select count(*) from tenant_domain`,
      sql`insert into tenant_domain (subdomain, tenant_id) values ('x', ${A.id})`,
      sql`update tenant_domain set tenant_id = ${B.id}`,
      sql`delete from tenant_domain`,
    ]) {
      expect(await pgError(app.db.execute(q))).toMatch(/permission denied/);
    }
  });

  it("grants the app role no privilege on any table in the no-RLS allowlist", async () => {
    // A table without RLS is only safe if the app cannot reach it directly.
    for (const table of NO_RLS_ALLOWLIST) {
      const [r] = await rows<{ any: boolean }>(
        app.db,
        sql`select has_table_privilege(current_user, ${table},
              'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as any`,
      );
      expect(r.any, table).toBe(false);
      const [c] = await rows<{ any: boolean }>(
        app.db,
        sql`select has_any_column_privilege(current_user, ${table},
              'SELECT, INSERT, UPDATE, REFERENCES') as any`,
      );
      expect(c.any, `${table} (column grants)`).toBe(false);
    }
  });
});

describe("resolve_tenant() / resolveTenantBySubdomain()", () => {
  const brand = (t: typeof A) => ({
    tenantId: t.id,
    isActive: true,
    name: t.name,
    logoUrl: null,
    primaryColor: t.primaryColor,
  });

  it("resolves each seed subdomain to its own tenant only, without tenant context", async () => {
    expect(await resolveTenantBySubdomain(A.subdomain, app.db)).toEqual(brand(A));
    expect(await resolveTenantBySubdomain(B.subdomain, app.db)).toEqual(brand(B));
    const r = await rows<{ tenant_id: string }>(
      app.db,
      sql`select tenant_id from resolve_tenant(${A.subdomain})`,
    );
    expect(r).toEqual([{ tenant_id: A.id }]);
  });

  it("normalises the input (trim, lowercase)", async () => {
    const r = await resolveTenantBySubdomain(`  ${A.subdomain.toUpperCase()}\t`, app.db);
    expect(r?.tenantId).toBe(A.id);
  });

  it("returns nothing for unknown, reserved or invalid subdomains", async () => {
    const misses = [
      "khong-ton-tai",
      "www",
      "APP",
      " admin ",
      "api",
      "mail",
      "",
      "   ",
      `${A.subdomain}.example`,
      `-${A.subdomain}`,
      `${A.subdomain}-`,
      A.subdomain.replace("-", "_"),
      "a".repeat(64),
      "%",
      `${A.subdomain}' or '1'='1`,
    ];
    for (const s of misses) {
      expect(await resolveTenantBySubdomain(s, app.db), JSON.stringify(s)).toBeNull();
    }
    const [n] = await rows<{ n: number }>(
      app.db,
      sql`select count(*)::int as n from resolve_tenant(null)`,
    );
    expect(n.n).toBe(0);
  });

  it("no center can be given the reserved subdomain mail; the rollback of 0184 frees it", async () => {
    const claim = sql`insert into tenant_domain (subdomain, tenant_id) values ('mail', ${A.id})`;
    const refused = await owner.db
      .transaction((tx) => tx.execute(claim))
      .then(() => null, (e: { cause?: unknown }) => e.cause);
    expect(refused).toMatchObject({ code: "23514", constraint_name: "tenant_domain_subdomain_check" });

    await inRolledBackTenant(
      ctxFor(A),
      async (tx) => {
        await tx.execute(sql.raw(ROLLBACK_0184));
        await tx.execute(claim);
        expect((await resolveTenantBySubdomain("mail", tx))?.tenantId).toBe(A.id);
        await tx.execute(sql`delete from tenant_domain where subdomain = 'mail'`);
        await tx.execute(sql.raw(REAPPLY_0184));
        expect(await resolveTenantBySubdomain("mail", tx)).toBeNull();
        expect(await resolveTenantBySubdomain(A.subdomain, tx)).toEqual(brand(A));
      },
      owner.db,
    );
  });

  it("reports a suspended center as inactive and hides a closed one", async () => {
    // Status is platform-controlled, so change it as the owner role and roll back.
    const run = (status: string) =>
      inRolledBackTenant(
        ctxFor(A),
        async (tx) => {
          await tx.execute(sql`update tenant set status = ${status} where id = ${A.id}`);
          return resolveTenantBySubdomain(A.subdomain, tx);
        },
        owner.db,
      );
    expect(await run("suspended")).toEqual({ ...brand(A), isActive: false });
    expect(await run("closed")).toBeNull();
    expect(await resolveTenantBySubdomain(A.subdomain, app.db)).toEqual(brand(A));
  });

  it("does not change the caller's tenant context", async () => {
    const r = await withTenant(
      ctxFor(B),
      async (tx) => {
        const resolved = await resolveTenantBySubdomain(A.subdomain, tx);
        const [after] = await rows<{ t: string; ids: string[] }>(
          tx,
          sql`select app_current_tenant_id()::text as t,
                (select array_agg(id::text) from tenant) as ids`,
        );
        return { resolved: resolved?.tenantId, ...after };
      },
      app.db,
    );
    expect(r).toEqual({ resolved: A.id, t: B.id, ids: [B.id] });

    // Without context, the context stays empty after the call.
    const [none] = await rows<{ t: string | null; n: number }>(
      app.db,
      sql`select (select tenant_id::text from resolve_tenant(${A.subdomain})) as x,
            app_current_tenant_id()::text as t, (select count(*)::int from tenant) as n`,
    );
    expect(none).toMatchObject({ t: null, n: 0 });
  });

  it("is SECURITY DEFINER with a pinned search_path, owned by the table owner, executable by the app only", async () => {
    const [f] = await rows<{
      secdef: boolean;
      volatility: string;
      config: string[];
      same_owner: boolean;
      public_exec: boolean;
      app_exec: boolean;
    }>(
      app.db,
      sql`select p.prosecdef as secdef, p.provolatile as volatility, p.proconfig as config,
            p.proowner = (select relowner from pg_class where oid = 'public.tenant'::regclass)
              as same_owner,
            exists (select 1 from aclexplode(p.proacl) a
                    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
            has_function_privilege(current_user, p.oid, 'EXECUTE') as app_exec
          from pg_proc p
          where p.oid = 'public.resolve_tenant(text)'::regprocedure`,
    );
    expect(f).toEqual({
      secdef: true,
      volatility: "v",
      config: ["search_path=pg_catalog, public, pg_temp"],
      same_owner: true,
      public_exec: false,
      app_exec: true,
    });
  });
});
