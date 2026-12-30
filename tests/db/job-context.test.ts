// Job request context (issue #50, ADR 0006 §4, drizzle/0008): the `system` actor,
// app.actor_type / app_current_actor_type(), sign-in tables closed to jobs, tenant fan-out
// without tenant_domain, and tenant isolation for a job running in one tenant. Runs as the
// APP role, except where a test needs the owner connection to suspend a tenant.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type SystemContext } from "@/db/context";
import { listActiveTenantIds } from "@/db/platform";
import { TenantNotActiveError, setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import { audit, writeAudit } from "@/lib/audit";
import { NO_APP_ACCESS } from "./catalog";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const owner = (t = A) => t.users.find((u) => u.role === "owner")!;
const ownerCtx = (t = A): RequestContext => ({
  tenantId: t.id,
  userId: owner(t).id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});
const systemCtx = (t = A): SystemContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
let ownerDb: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await ownerDb?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
const count = async (tx: Tx, query: ReturnType<typeof sql>) => (await rows<{ n: number }>(tx, query))[0].n;

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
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
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));
const read = <T,>(c: RequestContext, q: ReturnType<typeof sql>) => withTenant(c, (tx) => rows<T>(tx, q), app.db);

/** Sign-in data: before #50 a context without a user read all of it. */
const SIGN_IN_TABLES = [
  "user_credential",
  "one_time_code",
  "session",
  "portal_account",
  "portal_account_student",
  "login_attempt",
  "code_check_failure",
];

describe("app.actor_type and app_current_actor_type()", () => {
  it("withTenant sets the actor of every context shape", async () => {
    const actor = sql`select app_current_actor_type() as a`;
    expect(await read(ownerCtx(), actor)).toEqual([{ a: "user" }]);
    expect(await read(anonymousContext(A.id), actor)).toEqual([{ a: "anonymous" }]);
    expect(await read(systemCtx(), actor)).toEqual([{ a: "system" }]);
  });

  it("an inconsistent hand-made context matches no actor", async () => {
    const r = await inRolledBack(systemCtx(), async (tx) => {
      const out: (string | null)[] = [];
      // a system actor with a user id, a user without one, an unknown value
      for (const [type, userId, role] of [
        ["system", owner().id, "owner"],
        ["user", "", ""],
        ["admin", "", ""],
        ["platform", "", ""], // support is no actor (0185; platform-actor.test.ts)
      ]) {
        await tx.execute(sql`select set_config('app.actor_type', ${type}, true),
          set_config('app.user_id', ${userId}, true), set_config('app.role', ${role}, true)`);
        out.push((await rows<{ a: string | null }>(tx, sql`select app_current_actor_type() as a`))[0].a);
      }
      return out;
    });
    expect(r).toEqual([null, null, null, null]);
  });

  it("an anonymous actor with hand-set branch ids resolves to no actor and reads no branch rows", async () => {
    const branchIds = A.branches.map((b) => b.id).join(",");
    const tables = ["class_session", "class", "room"];
    for (const table of tables) {
      const n = await withTenant(ownerCtx(), (tx) => count(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`), app.db);
      expect(n, `seed has ${table} rows`).toBeGreaterThan(0);
    }
    const r = await inRolledBack(anonymousContext(A.id), async (tx) => {
      await tx.execute(sql`select set_config('app.branch_ids', ${branchIds}, true)`);
      const out: Record<string, unknown> = {
        actor: (await rows<{ a: string | null }>(tx, sql`select app_current_actor_type() as a`))[0].a,
      };
      for (const table of tables) {
        out[table] = await count(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`);
      }
      return out;
    });
    expect(r).toEqual({ actor: null, class_session: 0, class: 0, room: 0 });
  });

  it("the helper is owned by iem_owner and runs as the invoker", async () => {
    const [f] = await read<{ owner: string; secdef: boolean }>(
      ownerCtx(),
      sql`select pg_get_userbyid(proowner) as owner, prosecdef as secdef from pg_proc where proname = 'app_current_actor_type'`,
    );
    expect(f).toEqual({ owner: "iem_owner", secdef: false });
  });
});

/**
 * Adds, under tenant A's context, one row to each sign-in table the anonymous lookup reads that is
 * currently empty (other DB test files delete the seed's rows). Returns a cleanup that removes only
 * the rows added here.
 */
async function ensureSignInRows(): Promise<{ cleanup: () => Promise<void> }> {
  const undo: Array<() => Promise<unknown>> = [];
  const cleanup = async () => {
    for (const u of undo.reverse()) await u();
  };
  try {
    await addMissingSignInRows(undo);
  } catch (e) {
    await cleanup(); // never leave a half-added fixture behind
    throw e;
  }
  return { cleanup };
}

/** Deletes the fixture row and fails loudly if RLS let nothing through (a silent no-op would leak the row). */
async function removed(c: RequestContext, db: Db, q: ReturnType<typeof sql>): Promise<void> {
  const gone = await withTenant(c, (tx) => rows(tx, q), db);
  if (gone.length !== 1) throw new Error(`fixture cleanup removed ${gone.length} rows, expected 1`);
}

async function addMissingSignInRows(undo: Array<() => Promise<unknown>>): Promise<void> {
  const anon = anonymousContext(A.id);
  const has = (table: string) =>
    withTenant(anon, async (tx) => (await count(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`)) > 0, app.db);
  const tokenHash = randomUUID().replaceAll("-", "").repeat(2);
  const phone = "0100426" + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
  const marker = Buffer.alloc(32, 0x42);

  // The user-owned rows (credential, portal account and its student link) need the owner connection.
  const person = await withTenant(
    ownerCtx(),
    async (tx) => (await rows<{ guardian_id: string; student_id: string }>(tx, sql`select guardian_id::text, student_id::text from student_guardian limit 1`))[0],
    ownerDb.db,
  );
  const hasCredential = await withTenant(anon, async (tx) => (await count(tx, sql`select count(*)::int as n from user_credential where user_id = ${owner().id}`)) > 0, app.db);
  if (!hasCredential) {
    await withTenant(ownerCtx(), (tx) => tx.execute(sql`insert into user_credential (tenant_id, user_id, password_hash) values (${A.id}, ${owner().id}, 'x')`), ownerDb.db);
    undo.push(() => removed(ownerCtx(), ownerDb.db, sql`delete from user_credential where user_id = ${owner().id} returning 1`));
  }
  let accountId: string | null = null;
  if (!(await has("portal_account")) || !(await has("portal_account_student"))) {
    if (!(await has("portal_account"))) {
      accountId = (
        await withTenant(
          anon,
          async (tx) =>
            (
              await rows<{ id: string }>(
                tx,
                sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${person.guardian_id}, ${phone}) returning id::text`,
              )
            )[0].id,
          ownerDb.db,
        )
      );
      undo.push(() => removed(ownerCtx(), ownerDb.db, sql`delete from portal_account where id = ${accountId} returning 1`));
    }
    if (!(await has("portal_account_student"))) {
      const pa = accountId ?? (await withTenant(anon, async (tx) => (await rows<{ id: string; }>(tx, sql`select id::text from portal_account limit 1`))[0].id, app.db));
      await withTenant(
        anon,
        (tx) => tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${pa}, ${person.student_id})`),
        ownerDb.db,
      );
      undo.push(() =>
        removed(ownerCtx(), ownerDb.db, sql`delete from portal_account_student where portal_account_id = ${pa} and student_id = ${person.student_id} returning 1`),
      );
    }
  }
  if (!(await has("one_time_code"))) {
    await withTenant(anon, (tx) => tx.execute(sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
      values (${A.id}, ${phone}, ${tokenHash}, 'sms', now() + interval '5 minutes')`), app.db);
    undo.push(() => removed(anon, app.db, sql`delete from one_time_code where code_hash = ${tokenHash} and phone = ${phone} returning 1`));
  }
  if (!(await has("session"))) {
    await withTenant(anon, (tx) => tx.execute(sql`insert into session (token_hash, tenant_id, user_id, auth_method, idle_expires_at, expires_at)
      values (${tokenHash}, ${A.id}, ${owner().id}, 'password', now() + interval '1 day', now() + interval '30 days')`), app.db);
    undo.push(() => removed(anon, app.db, sql`delete from session where token_hash = ${tokenHash} returning 1`));
  }
  if (!(await has("login_attempt"))) {
    const id = await withTenant(anon, async (tx) => (await rows<{ id: string }>(tx, sql`insert into login_attempt (tenant_id, email_hmac, success) values (${A.id}, ${marker}, true) returning id::text`))[0].id, app.db);
    undo.push(() => removed(anon, app.db, sql`delete from login_attempt where id = ${id} returning 1`));
  }
}

describe("a system job cannot read or write sign-in data (#50, ADR 0008)", () => {
  it("reads none of the credentials, codes, sessions, portal accounts or login attempts", async () => {
    for (const table of SIGN_IN_TABLES) {
      const n = await withTenant(systemCtx(), (tx) => count(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`), app.db);
      expect(n, table).toBe(0);
    }
  });

  it("cannot write them either", async () => {
    const t = owner();
    for (const q of [
      sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
          values (${A.id}, '0100000001', 'h', 'sms', now() + interval '5 minutes')`,
      sql`insert into session (token_hash, tenant_id, user_id, auth_method, idle_expires_at, expires_at)
          values (${"f".repeat(64)}, ${A.id}, ${t.id}, 'password', now() + interval '1 day', now() + interval '30 days')`,
      sql`insert into user_credential (tenant_id, user_id, password_hash) values (${A.id}, ${randomUUID()}, 'x')`,
    ]) {
      expect(await failsIn(systemCtx(), q)).toMatch(/row-level security/);
    }
    const touched = await inRolledBack(systemCtx(), async (tx) => ({
      cred: (await rows(tx, sql`update user_credential set password_hash = 'x' returning 1`)).length,
      code: (await rows(tx, sql`delete from one_time_code returning 1`)).length,
      sess: (await rows(tx, sql`delete from session returning 1`)).length,
      portal: (await rows(tx, sql`update portal_account set last_sign_in_at = now() returning 1`)).length,
    }));
    expect(touched).toEqual({ cred: 0, code: 0, sess: 0, portal: 0 });
  });

  it("the anonymous sign-in lookup still reads them", async () => {
    // Other test files delete sign-in rows, so make sure each table has one, committed under tenant
    // context and removed again in `finally` (only what this test added).
    const added = await ensureSignInRows();
    try {
      const r = await withTenant(
        anonymousContext(A.id),
        async (tx) => ({
          credential: await count(tx, sql`select count(*)::int as n from user_credential where user_id = ${owner().id}`),
          codes: await count(tx, sql`select count(*)::int as n from one_time_code`),
          sessions: await count(tx, sql`select count(*)::int as n from session`),
          accounts: await count(tx, sql`select count(*)::int as n from portal_account`),
          links: await count(tx, sql`select count(*)::int as n from portal_account_student`),
          attempts: await count(tx, sql`select count(*)::int as n from login_attempt`),
        }),
        app.db,
      );
      expect(r.credential).toBe(1);
      for (const [k, v] of Object.entries(r)) expect(v, k).toBeGreaterThan(0);
    } finally {
      await added.cleanup();
    }
  });

  it("an anonymous context has no branches, and a context without a user must name its actor", async () => {
    await expect(
      withTenant({ ...anonymousContext(A.id), branchIds: [A.branches[0].id] }, async () => null, app.db),
    ).rejects.toThrow();
    await expect(
      withTenant({ tenantId: A.id, userId: null, role: null, branchIds: [] } as unknown as RequestContext, async () => null, app.db),
    ).rejects.toThrow();
  });
});

describe("login_attempt is reachable only by the anonymous actor (drizzle/0008)", () => {
  const attempt = sql`insert into login_attempt (tenant_id, email_hmac, ip, success, reason)
      values (${A.id}, decode(repeat('ab', 32), 'hex'), '192.0.2.77', false, 'wrong_password')`;

  it("a system job and a signed-in owner neither read nor write it", async () => {
    for (const c of [systemCtx(), ownerCtx()]) {
      const actor = c.actorType ?? "user";
      expect(await read<{ n: number }>(c, sql`select count(*)::int as n from login_attempt`), actor).toEqual([{ n: 0 }]);
      expect(await failsIn(c, attempt), actor).toMatch(/row-level security/);
      const deleted = await inRolledBack(c, (tx) => rows(tx, sql`delete from login_attempt returning 1`));
      expect(deleted, actor).toHaveLength(0);
    }
  });

  it("the anonymous sign-in flow writes, counts and deletes attempts", async () => {
    const r = await inRolledBack(anonymousContext(A.id), async (tx) => {
      await tx.execute(attempt);
      return {
        mine: await count(tx, sql`select count(*)::int as n from login_attempt where ip = '192.0.2.77'`),
        deleted: (await rows(tx, sql`delete from login_attempt where ip = '192.0.2.77' returning 1`)).length,
      };
    });
    expect(r).toEqual({ mine: 1, deleted: 1 });
  });
});

describe("a job running in one tenant (ADR 0006 §6.6)", () => {
  it("sees its tenant's rows, every branch, and nothing of the other tenant", async () => {
    const tables = (
      await rows<{ table_name: string }>(
        ownerDb.db,
        sql`select table_name from information_schema.columns
            where table_schema = 'public' and column_name = 'tenant_id' and table_name <> 'tenant_domain'
            order by table_name`,
      )
    )
      .map((r) => r.table_name)
      .filter((t) => !NO_APP_ACCESS.includes(t));
    const r = await withSystemActor(
      A.id,
      async (tx, c) => {
        const others: Record<string, number> = {};
        for (const t of tables) {
          others[t] = await count(tx, sql`select count(*)::int as n from ${sql.identifier(t)} where tenant_id <> ${A.id}`);
        }
        return {
          branches: c.branchIds.length,
          tenants: await count(tx, sql`select count(*)::int as n from tenant`),
          sessions: await count(tx, sql`select count(*)::int as n from class_session`),
          sessionBranches: await count(tx, sql`select count(distinct branch_id)::int as n from class_session`),
          others,
        };
      },
      app.db,
    );
    expect(r.branches).toBe(A.branches.length);
    expect(r.tenants).toBe(1);
    expect(r.sessions).toBeGreaterThan(0);
    expect(r.sessionBranches).toBe(A.branches.length);
    expect(Object.entries(r.others).filter(([, n]) => n > 0)).toEqual([]);
  });

  it("cannot write rows of the other tenant or read them by id", async () => {
    expect(
      await failsIn(
        systemCtx(),
        sql`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${B.id}, 'system', 'seed.created', 'tenant')`,
      ),
    ).toMatch(/row-level security/);
    const r = await read<{ n: number }>(
      systemCtx(),
      sql`select (select count(*) from branch where id = ${B.branches[0].id})::int
            + (select count(*) from tenant where id = ${B.id})::int as n`,
    );
    expect(r).toEqual([{ n: 0 }]);
    // Switching to tenant B with tenant A's branch list sees no branch-scoped rows of B.
    const mixed = await inRolledBack(systemCtx(), async (tx) => {
      await setRequestContext(tx, { ...systemCtx(B), branchIds: A.branches.map((b) => b.id) });
      return count(tx, sql`select count(*)::int as n from class_session`);
    });
    expect(mixed).toBe(0);
  });

  it("writes its audit entries as the system actor", async () => {
    const marker = randomUUID();
    await withSystemActor(
      A.id,
      (tx) => writeAudit(tx, { action: "seed.created", entityType: "tenant", entityId: A.id, request: { requestId: marker } }),
      app.db,
    );
    await audit(systemCtx(), "seed.created", "tenant", A.id, undefined, { request: { requestId: marker } });
    const r = await read<{ actor_type: string; actor_user_id: string | null }>(
      ownerCtx(),
      sql`select actor_type, actor_user_id from audit_log where request_id = ${marker}`,
    );
    expect(r).toEqual([
      { actor_type: "system", actor_user_id: null },
      { actor_type: "system", actor_user_id: null },
    ]);
  });

  it("does not run for a suspended or unknown tenant", async () => {
    const setStatus = (status: string) =>
      withTenant(anonymousContext(A.id), (tx) => tx.execute(sql`update tenant set status = ${status} where id = ${A.id}`), ownerDb.db);
    await setStatus("suspended");
    try {
      await expect(withSystemActor(A.id, async () => "ran", app.db)).rejects.toBeInstanceOf(TenantNotActiveError);
      const ids = await listActiveTenantIds(app.db);
      expect(ids).not.toContain(A.id);
      expect(ids).toContain(B.id);
    } finally {
      await setStatus("active");
    }
    await expect(withSystemActor(randomUUID(), async () => "ran", app.db)).rejects.toBeInstanceOf(TenantNotActiveError);
    expect(await withSystemActor(A.id, async () => "ran", app.db)).toBe("ran");
  });
});

describe("tenant fan-out without tenant_domain (app_active_tenant_ids)", () => {
  it("lists active tenant ids for the system actor with no tenant context, and resets the context", async () => {
    const ids = await listActiveTenantIds(app.db);
    expect(ids).toEqual(expect.arrayContaining([A.id, B.id]));
    const after = await app.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.actor_type', 'system', true)`);
      await tx.execute(sql`select * from app_active_tenant_ids()`);
      return rows<{ t: string }>(tx, sql`select current_setting('app.tenant_id', true) as t`);
    });
    expect(after).toEqual([{ t: "" }]);
  });

  it("is refused inside a tenant context and for every other actor", async () => {
    const q = sql`select * from app_active_tenant_ids()`;
    for (const c of [systemCtx(), ownerCtx(), anonymousContext(A.id)]) {
      expect(await failsIn(c, q)).toMatch(/only the system actor without a tenant context/);
    }
    // No context at all (a query outside withTenant).
    expect(await pgError(app.db.execute(q))).toMatch(/only the system actor without a tenant context/);
  });

  it("the app role still has no privilege on tenant_domain", async () => {
    expect(await pgError(app.db.execute(sql`select tenant_id from tenant_domain`))).toMatch(/permission denied/);
    const [f] = await read<{ secdef: boolean; config: string[] }>(
      ownerCtx(),
      sql`select prosecdef as secdef, proconfig as config from pg_proc where proname = 'app_active_tenant_ids'`,
    );
    expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"] });
  });
});
