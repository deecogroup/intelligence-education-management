// Schema conventions that apply to every table (ADR 0005) and the v1 follow-ups of issue #49:
// the shared updated_at trigger, version columns for optimistic locking, foreign-key indexes,
// and the staff credential table (ADR 0008). Catalogue checks run as the OWNER role; behaviour
// checks run as the APP role inside withTenant.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
function ctx(role: StaffRole, t = A): RequestContext {
  const u = user(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const preSignIn = (t = A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

describe("updated_at is maintained by the database (ADR 0005, #49)", () => {
  it("every public table with updated_at has the shared BEFORE UPDATE trigger", async () => {
    const r = await rows<{ table_name: string; ok: boolean }>(
      owner.db,
      sql`select c.table_name,
                 exists (
                   select 1 from pg_trigger tg
                   join pg_proc p on p.oid = tg.tgfoid
                   where tg.tgrelid = format('public.%I', c.table_name)::regclass
                     and tg.tgname = c.table_name || '_touch_updated_at'
                     and p.proname = 'app_touch_updated_at'
                     and not tg.tgisinternal
                     -- BEFORE (2) | ROW (1) | UPDATE (16)
                     and tg.tgtype & (1 | 2 | 16) = (1 | 2 | 16)
                 ) as ok
          from information_schema.columns c
          where c.table_schema = 'public' and c.column_name = 'updated_at'
          order by c.table_name`,
    );
    expect(r.length).toBeGreaterThanOrEqual(14);
    expect(r.filter((x) => !x.ok).map((x) => x.table_name)).toEqual([]);
  });

  it("an UPDATE sets updated_at to the transaction time, whatever the statement says", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const b = A.branches[0].id;
      const [branchRow] = await rows<{ touched: boolean }>(
        tx,
        sql`update branch set name = name, updated_at = '2000-01-01' where id = ${b}
            returning updated_at = now() as touched`,
      );
      const [setting] = await rows<{ touched: boolean; later: boolean }>(
        tx,
        sql`update tenant_setting set value = value where key = 'schedule.travel_buffer_minutes'
            returning updated_at = now() as touched, updated_at > created_at as later`,
      );
      // tenant has a column-level UPDATE grant without updated_at being required.
      const [tenantRow] = await rows<{ touched: boolean }>(
        tx,
        sql`update tenant set name = name returning updated_at = now() as touched`,
      );
      return { branchRow, setting, tenantRow };
    });
    expect(r).toEqual({
      branchRow: { touched: true },
      setting: { touched: true, later: true },
      tenantRow: { touched: true },
    });
  });
});

describe("optimistic locking with version (ADR 0005, 0007, #49)", () => {
  it("form-edited tables have version integer NOT NULL DEFAULT 1", async () => {
    const tables = [
      "tenant",
      "branch",
      "app_user",
      "tenant_setting",
      "student",
      "guardian",
      "course",
      "course_fee",
      "enrolment",
      "portal_account",
      "room",
      "holiday",
      "teacher",
      "class",
      "class_session",
      "class_enrolment",
      "attendance",
      "syllabus",
      "syllabus_lesson",
      "lesson_report",
      "exercise",
      "absence_report",
      "message_setting",
    ];
    const r = await rows<{ table_name: string; data_type: string; is_nullable: string; column_default: string }>(
      owner.db,
      sql`select table_name, data_type, is_nullable, column_default from information_schema.columns
          where table_schema = 'public' and column_name = 'version'`,
    );
    for (const t of tables) {
      expect(r.find((x) => x.table_name === t), t).toMatchObject({
        data_type: "integer",
        is_nullable: "NO",
        column_default: "1",
      });
    }
  });

  const bump = (table: "tenant" | "branch" | "app_user" | "tenant_setting", where: ReturnType<typeof sql>, loaded: number) =>
    sql`update ${sql.identifier(table)} set version = version + 1
        where ${where} and version = ${loaded} returning version`;

  it("an edit with the loaded version bumps it; a stale version updates nothing", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const out: Record<string, { first: unknown[]; stale: unknown[] }> = {};
      const targets = {
        tenant: sql`id = ${A.id}`,
        branch: sql`id = ${A.branches[0].id}`,
        app_user: sql`id = ${user("teacher").id}`,
        tenant_setting: sql`key = 'schedule.travel_buffer_minutes'`,
      } as const;
      for (const [table, where] of Object.entries(targets) as [keyof typeof targets, ReturnType<typeof sql>][]) {
        out[table] = {
          first: await rows(tx, bump(table, where, 1)),
          stale: await rows(tx, bump(table, where, 1)),
        };
      }
      return out;
    });
    for (const table of ["tenant", "branch", "app_user", "tenant_setting"]) {
      expect(r[table], table).toEqual({ first: [{ version: 2 }], stale: [] });
    }
  });

  it("the app may update tenant.version but still not tenant.status (column-level grants)", async () => {
    const r = await rows<{ column_name: string }>(
      owner.db,
      sql`select column_name from information_schema.column_privileges
          where grantee = 'iem_app' and table_name = 'tenant' and privilege_type = 'UPDATE'
          order by column_name`,
    );
    const cols = r.map((x) => x.column_name);
    expect(cols).toContain("version");
    expect(cols).not.toContain("status");
  });
});

describe("indexes (ADR 0005)", () => {
  it("tenant_setting has created_at and an index on (tenant_id, updated_by)", async () => {
    const [r] = await rows<{ has_created: boolean; has_index: boolean }>(
      owner.db,
      sql`select
            exists (select 1 from information_schema.columns
                    where table_name = 'tenant_setting' and column_name = 'created_at') as has_created,
            exists (select 1 from pg_indexes
                    where tablename = 'tenant_setting' and indexname = 'tenant_setting_tenant_id_updated_by_idx') as has_index`,
    );
    expect(r).toEqual({ has_created: true, has_index: true });
  });

  it("every foreign key is backed by an index whose leading columns are foreign-key columns", async () => {
    // An index qualifies when its first min(2, n) columns are all among the n foreign-key
    // columns, e.g. (tenant_id, enrolment_id, revision) for (tenant_id, enrolment_id, branch_id).
    const r = await rows<{ fk: string }>(
      owner.db,
      sql`select c.conname as fk
          from pg_constraint c
          where c.contype = 'f' and c.connamespace = 'public'::regnamespace
            and not exists (
              select 1 from pg_index i
              where i.indrelid = c.conrelid
                and (select bool_and(i.indkey[k] = any (c.conkey))
                     from generate_series(0, least(2, cardinality(c.conkey)) - 1) as k)
            )
          order by 1`,
    );
    expect(r.map((x) => x.fk)).toEqual([]);
  });
});

describe("staff credentials (ADR 0008)", () => {
  it("app_user no longer carries a password hash", async () => {
    const r = await rows<{ n: number }>(
      owner.db,
      sql`select count(*)::int as n from information_schema.columns
          where table_name = 'app_user' and column_name = 'password_hash'`,
    );
    expect(r[0].n).toBe(0);
  });

  it("before sign-in, a user's credential can be looked up within the center only", async () => {
    const id = user("teacher").id;
    const q = sql`select count(*)::int as n from user_credential where user_id = ${id}`;
    expect((await withTenant(preSignIn(), (tx) => rows<{ n: number }>(tx, q), app.db))[0].n).toBe(1);
    expect((await withTenant(preSignIn(B), (tx) => rows<{ n: number }>(tx, q), app.db))[0].n).toBe(0);
  });

  it("a signed-in user sees only their own credential; the owner cannot read others' hashes", async () => {
    for (const role of ["owner", "teacher", "hr"] as const) {
      const r = await withTenant(
        ctx(role),
        (tx) => rows<{ user_id: string }>(tx, sql`select user_id from user_credential`),
        app.db,
      );
      expect(r, role).toEqual([{ user_id: user(role).id }]);
    }
  });

  it("a signed-in user cannot set another user's password", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const u = await rows(
        tx,
        sql`update user_credential set password_hash = 'x' where user_id = ${user("teacher").id} returning 1`,
      );
      const own = await rows(
        tx,
        sql`update user_credential set password_hash = 'x', password_changed_at = now()
            where user_id = ${user("owner").id} returning 1`,
      );
      return { other: u.length, own: own.length };
    });
    expect(r).toEqual({ other: 0, own: 1 });
  });
});
