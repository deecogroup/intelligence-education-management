// Auth tables (issue #5, 0004-auth, 0008): what 0006_auth_sessions adds on top of the session
// and user_credential tables of 0004_schema_v2_records (login_attempt, the session checks and
// the narrow UPDATE grant), and the seeded dev password. Runs as the APP role. The session
// policies themselves are covered in schema-v2-records.test.ts ("B4: sign-in tables").
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { verify } from "@node-rs/argon2";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { authSession as session, loginAttempt } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext } from "@/db/context";
import { SIGN_IN_FAILURE_REASONS } from "@/lib/audit/actions";
import { SEED_PASSWORD, SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const ownerOf = (t: typeof A) => t.users.find((u) => u.role === "owner")!;
const teacherOf = (t: typeof A) => t.users.find((u) => u.role === "teacher")!;

const ownerCtx = (t: typeof A): RequestContext => ({
  tenantId: t.id,
  userId: ownerOf(t).id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});
/** The context sign-in runs in: tenant from the host, no user yet. */
const preSignIn = (t: typeof A): RequestContext => anonymousContext(t.id);

let app: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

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
async function inRolledBackTenant<T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      ctx,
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

/** session.token_hash form: sha256 as 64 lowercase hex characters. */
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** login_attempt.email_hmac form: 32 raw bytes. */
const digest32 = (s: string) => createHash("sha256").update(s).digest();
const DAY = 24 * 60 * 60 * 1000;

function newSession(t: typeof A, userId = teacherOf(t).id) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  return {
    token,
    row: {
      tokenHash: sha256(token),
      tenantId: t.id,
      userId,
      idleExpiresAt: new Date(now + 14 * DAY),
      expiresAt: new Date(now + 30 * DAY),
      ip: "198.51.100.7",
      userAgent: "test",
      authMethod: "password" as const,
    },
  };
}

const countSessionsByHash = (tx: Tx, hash: string) =>
  rows<{ n: number }>(tx, sql`select count(*)::int as n from session where token_hash = ${hash}`).then(
    (r) => r[0].n,
  );

describe("grants", () => {
  const priv = (table: string, p: string) =>
    rows<{ ok: boolean }>(app.db, sql`select has_table_privilege(current_user, ${table}, ${p}) as ok`).then(
      (r) => r[0].ok,
    );
  const colPriv = (table: string, col: string, p: string) =>
    rows<{ ok: boolean }>(
      app.db,
      sql`select has_column_privilege(current_user, ${table}, ${col}, ${p}) as ok`,
    ).then((r) => r[0].ok);

  it("session: SELECT, INSERT, DELETE; UPDATE only on last_seen_at and idle_expires_at", async () => {
    expect(await priv("session", "SELECT")).toBe(true);
    expect(await priv("session", "INSERT")).toBe(true);
    expect(await priv("session", "DELETE")).toBe(true);
    expect(await priv("session", "UPDATE")).toBe(false);
    expect(await priv("session", "TRUNCATE")).toBe(false);
    expect(await colPriv("session", "last_seen_at", "UPDATE")).toBe(true);
    expect(await colPriv("session", "idle_expires_at", "UPDATE")).toBe(true);
    for (const col of [
      "token_hash",
      "tenant_id",
      "user_id",
      "portal_account_id",
      "created_at",
      "expires_at",
      "ip",
      "user_agent",
      "auth_method",
    ]) {
      expect(await colPriv("session", col, "UPDATE"), col).toBe(false);
    }
  });

  it("login_attempt: SELECT, INSERT, DELETE; never UPDATE or TRUNCATE", async () => {
    expect(await priv("login_attempt", "SELECT")).toBe(true);
    expect(await priv("login_attempt", "INSERT")).toBe(true);
    expect(await priv("login_attempt", "DELETE")).toBe(true);
    expect(await priv("login_attempt", "UPDATE")).toBe(false);
    expect(await priv("login_attempt", "TRUNCATE")).toBe(false);
  });

  it("both tables have row-level security enabled and forced", async () => {
    const r = await rows<{ relname: string; on: boolean; forced: boolean }>(
      app.db,
      sql`select relname, relrowsecurity as on, relforcerowsecurity as forced from pg_class
          where relnamespace = 'public'::regnamespace and relname in ('session', 'login_attempt')
          order by relname`,
    );
    expect(r).toEqual([
      { relname: "login_attempt", on: true, forced: true },
      { relname: "session", on: true, forced: true },
    ]);
  });
});

describe("session", () => {
  it("is found by token hash in the pre-sign-in context of its own center only", async () => {
    const { token, row } = newSession(A);
    await withTenant(preSignIn(A), (tx) => tx.insert(session).values(row), app.db);
    try {
      const hash = sha256(token);
      const inA = await withTenant(preSignIn(A), (tx) => countSessionsByHash(tx, hash), app.db);
      const inB = await withTenant(preSignIn(B), (tx) => countSessionsByHash(tx, hash), app.db);
      const inBOwner = await withTenant(ownerCtx(B), (tx) => countSessionsByHash(tx, hash), app.db);
      expect({ inA, inB, inBOwner }).toEqual({ inA: 1, inB: 0, inBOwner: 0 });
    } finally {
      await withTenant(
        ownerCtx(A),
        (tx) => tx.execute(sql`delete from session where token_hash = ${row.tokenHash}`),
        app.db,
      );
    }
  });

  it("tenant B cannot read, update or delete A's sessions", async () => {
    const r = await inRolledBackTenant(ownerCtx(B), async (tx) => ({
      read: await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from session where tenant_id = ${A.id}`,
      ),
      updated: await rows(
        tx,
        sql`update session set last_seen_at = now() where tenant_id = ${A.id} returning 1`,
      ),
      deleted: await rows(tx, sql`delete from session where tenant_id = ${A.id} returning 1`),
    }));
    expect(r).toEqual({ read: [{ n: 0 }], updated: [], deleted: [] });
  });

  it("cannot be inserted for another tenant or for another tenant's user", async () => {
    expect(
      await pgError(
        inRolledBackTenant(preSignIn(A), (tx) => tx.insert(session).values(newSession(B).row)),
      ),
    ).toMatch(/row-level security/);
    expect(
      await pgError(
        inRolledBackTenant(preSignIn(A), (tx) =>
          tx.insert(session).values({ ...newSession(A).row, userId: ownerOf(B).id }),
        ),
      ),
    ).toMatch(/foreign key/);
  });

  it("lets the app extend the idle window but no other column", async () => {
    const { row } = newSession(A);
    const extended = await inRolledBackTenant(preSignIn(A), async (tx) => {
      await tx.insert(session).values(row);
      return rows(
        tx,
        sql`update session set last_seen_at = now(), idle_expires_at = now() + interval '1 day'
            where token_hash = ${row.tokenHash} returning 1`,
      );
    });
    expect(extended).toHaveLength(1);
    for (const set of [
      sql`expires_at = now() + interval '90 days'`,
      sql`user_id = ${ownerOf(A).id}`,
      sql`token_hash = ${sha256("other")}`,
      sql`tenant_id = ${B.id}`,
      sql`auth_method = 'password'`,
      sql`ip = '203.0.113.1'`,
      sql`created_at = now()`,
    ]) {
      const message = await pgError(
        inRolledBackTenant(preSignIn(A), async (tx) => {
          await tx.insert(session).values(row);
          await tx.execute(sql`update session set ${set} where token_hash = ${row.tokenHash}`);
        }),
      );
      expect(message).toMatch(/permission denied/);
    }
  });

  it("is deleted with its user (ON DELETE CASCADE)", async () => {
    const { row } = newSession(A);
    const left = await inRolledBackTenant(preSignIn(A), async (tx) => {
      // Created before sign-in (the owner may not create sessions for others), then removed
      // as the owner.
      await tx.insert(session).values(row);
      await tx.execute(
        sql`select set_config('app.actor_type', 'user', true), set_config('app.user_id', ${ownerOf(A).id}, true),
                   set_config('app.role', 'owner', true)`,
      );
      // Only the owner deletes a login (0118, app_user_owner_delete).
      await tx.execute(sql`delete from app_user where id = ${row.userId}`);
      return countSessionsByHash(tx, row.tokenHash);
    });
    expect(left).toBe(0);
  });

  it("enforces the CHECK constraints", async () => {
    const base = newSession(A).row;
    const bad = [
      { ...base, tokenHash: "ab".repeat(16) },
      { ...base, tokenHash: sha256("x").toUpperCase() },
      { ...base, authMethod: "one_time_code" as unknown as "password" },
      { ...base, idleExpiresAt: new Date(base.expiresAt.getTime() + 1000) },
      { ...base, userAgent: "x".repeat(257) },
    ];
    for (const values of bad) {
      const message = await pgError(
        inRolledBackTenant(preSignIn(A), (tx) => tx.insert(session).values(values)),
      );
      expect(message).toMatch(/check constraint/);
    }
  });
});

describe("login_attempt", () => {
  const attempt = (t: typeof A) => ({
    tenantId: t.id,
    emailHmac: digest32("hmac-input-for-test"),
    ip: "198.51.100.9",
    success: false,
    reason: "wrong_password",
  });

  it("tenant B cannot read or delete A's attempts, nor insert for A", async () => {
    const r = await inRolledBackTenant(preSignIn(B), async (tx) => ({
      read: await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from login_attempt where tenant_id = ${A.id}`,
      ),
      deleted: await rows(tx, sql`delete from login_attempt where tenant_id = ${A.id} returning 1`),
    }));
    expect(r).toEqual({ read: [{ n: 0 }], deleted: [] });
    expect(
      await pgError(
        inRolledBackTenant(preSignIn(B), (tx) => tx.insert(loginAttempt).values(attempt(A))),
      ),
    ).toMatch(/row-level security/);
  });

  it("can be inserted, counted and cleaned up in the pre-sign-in context; never updated", async () => {
    const r = await inRolledBackTenant(preSignIn(A), async (tx) => {
      await tx.insert(loginAttempt).values(attempt(A));
      const [c] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from login_attempt
            where ip = '198.51.100.9' and not success
              and created_at > now() - interval '15 minutes'`,
      );
      const del = await rows(tx, sql`delete from login_attempt where ip = '198.51.100.9' returning 1`);
      return { counted: c.n, deleted: del.length };
    });
    expect(r).toEqual({ counted: 1, deleted: 1 });
    for (const q of [sql`update login_attempt set success = true, reason = null`, sql`truncate login_attempt`]) {
      expect(await pgError(inRolledBackTenant(preSignIn(A), (tx) => tx.execute(q)))).toMatch(
        /permission denied/,
      );
    }
  });

  it("requires a reason exactly on failure, from the known list, and a 32-byte digest", async () => {
    for (const values of [
      { ...attempt(A), reason: null },
      { ...attempt(A), success: true },
      { ...attempt(A), reason: "bad_guess" },
      { ...attempt(A), emailHmac: Buffer.from("plain@example") },
    ]) {
      const message = await pgError(
        inRolledBackTenant(preSignIn(A), (tx) => tx.insert(loginAttempt).values(values)),
      );
      expect(message).toMatch(/check constraint/);
    }
    const ok = await inRolledBackTenant(preSignIn(A), (tx) =>
      tx
        .insert(loginAttempt)
        .values({ ...attempt(A), success: true, reason: null })
        .returning({ id: loginAttempt.id }),
    );
    expect(ok).toHaveLength(1);
  });
});

/** The values listed in login_attempt_reason_check, as the database has it. */
async function reasonCheckValues(q: (text: string) => Promise<{ def: string }[]>): Promise<string[]> {
  const [{ def }] = await q(
    `select pg_get_constraintdef(oid) as def from pg_constraint
      where conrelid = 'public.login_attempt'::regclass and conname = 'login_attempt_reason_check'`,
  );
  return [...def.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
}

describe("login_attempt reasons (issue #54, 0042)", () => {
  it("the reason CHECK lists exactly SIGN_IN_FAILURE_REASONS, including account_not_active", async () => {
    const values = await reasonCheckValues((text) => rows<{ def: string }>(app.db, sql.raw(text)));
    expect(values).toEqual([...SIGN_IN_FAILURE_REASONS].sort());
    expect(values).toContain("account_not_active");
    const ok = await inRolledBackTenant(preSignIn(A), (tx) =>
      tx
        .insert(loginAttempt)
        .values({
          tenantId: A.id,
          emailHmac: digest32("invited-reason"),
          ip: "198.51.100.9",
          success: false,
          reason: "account_not_active",
        })
        .returning({ id: loginAttempt.id }),
    );
    expect(ok).toHaveLength(1);
  });

  it("rollback restores the pre-0042 list and maps account_not_active attempts to account_disabled", async () => {
    const downSql = readFileSync(
      path.resolve(import.meta.dirname, "../../drizzle/down/0042_sign_in_not_active_reason.sql"),
      "utf8",
    );
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: { values: string[]; reasons: string[]; insertError: string; forced: boolean } | undefined;
    try {
      await s
        .begin(async (tx) => {
          await tx.unsafe(`ALTER TABLE login_attempt NO FORCE ROW LEVEL SECURITY`);
          const [{ id }] = await tx<{ id: string }[]>`insert into login_attempt (tenant_id, email_hmac, ip, success, reason)
            values (${A.id}, ${digest32("rollback-0042")}, '198.51.100.10', false, 'account_not_active') returning id`;
          await tx.unsafe(`ALTER TABLE login_attempt FORCE ROW LEVEL SECURITY`);
          await tx.unsafe(downSql);
          const values = await reasonCheckValues((text) => tx.unsafe(text) as unknown as Promise<{ def: string }[]>);
          await tx.unsafe(`ALTER TABLE login_attempt NO FORCE ROW LEVEL SECURITY`);
          const reasons = (await tx<{ reason: string }[]>`select reason from login_attempt where id = ${id}`).map(
            (r) => r.reason,
          );
          await tx.unsafe(`ALTER TABLE login_attempt FORCE ROW LEVEL SECURITY`);
          const [{ forced }] = await tx<{ forced: boolean }[]>`select relforcerowsecurity as forced from pg_class
            where oid = 'public.login_attempt'::regclass`;
          let insertError = "";
          await tx.unsafe(`SAVEPOINT s; ALTER TABLE login_attempt NO FORCE ROW LEVEL SECURITY`);
          try {
            await tx`insert into login_attempt (tenant_id, email_hmac, ip, success, reason)
              values (${A.id}, ${digest32("rollback-0042-b")}, '198.51.100.10', false, 'account_not_active')`;
          } catch (e) {
            insertError = (e as Error).message;
          }
          await tx.unsafe(`ROLLBACK TO SAVEPOINT s`);
          out = { values, reasons, insertError, forced };
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out).toEqual({
      values: [...SIGN_IN_FAILURE_REASONS].filter((r) => r !== "account_not_active").sort(),
      reasons: ["account_disabled"],
      insertError: expect.stringMatching(/login_attempt_reason_check/),
      forced: true,
    });
  });
});

describe("credentials (ADR 0008)", () => {
  it("app_user has no password or disabled_at column; status is the only account state", async () => {
    const cols = await rows<{ column_name: string }>(
      app.db,
      sql`select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'app_user'
            and column_name in ('password_hash', 'password_changed_at', 'disabled_at')`,
    );
    expect(cols).toEqual([]);
  });

  it("seeded staff users sign in with the documented fake password (argon2id, 0004 parameters)", async () => {
    const users = await withTenant(
      preSignIn(A),
      (tx) =>
        rows<{ password_hash: string; password_changed_at: Date | null }>(
          tx,
          sql`select c.password_hash, c.password_changed_at
              from app_user u join user_credential c on c.tenant_id = u.tenant_id and c.user_id = u.id`,
        ),
      app.db,
    );
    expect(users).toHaveLength(A.users.length);
    for (const u of users) {
      expect(u.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(u.password_changed_at).not.toBeNull();
    }
    expect(await verify(users[0].password_hash, SEED_PASSWORD)).toBe(true);
    expect(await verify(users[0].password_hash, "sai-mat-khau")).toBe(false);
  });
});
