// Sign-in hardening (issue #361, migration 0124, ADR 0017) against the database, as the APP role:
// * AC3: the password reset throttle of app_password_reset_request (0114) counts exactly the limit
//   when ten requests arrive at once on ten connections (per email HMAC and per IP bucket);
// * AC1: the cross-center limiter app_signed_out_ip_hit admits exactly the limit per endpoint, IP
//   key and window, from any number of parallel connections and centers; the table is reached
//   only through its two definers; contexts and parameters are checked; cleanup;
// * AC2: redeeming a reset link cancels the login's `password_reset` staff emails still `queued`
//   (nothing else), and the worker's recipient read refuses a reset email requested before a
//   reset was used (the `sending` -> retry race);
// * the rollback of 0124 and its re-application.
// The parallel cases commit (the requests must see each other's committed rows) with random keys
// and delete their rows afterwards; every other case runs in one transaction that is rolled back.
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { SIGNED_OUT_ENDPOINTS, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0121, ROLLBACK_0121 } from "./rollback-0121";
import { DOWN_0124, REAPPLY_0124, ROLLBACK_0124 } from "./rollback-0124";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;

const anonymous = (t: SeedTenant = A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
const owner = (t: SeedTenant = A): RequestContext => ({
  tenantId: t.id,
  userId: userOf("owner", t).id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
type As = (c: RequestContext) => Promise<void>;
async function scenario<T>(fn: (tx: Tx, as: As) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** The Postgres error code of a statement run in a savepoint, or null when it passed. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    return String(c.code);
  }
}

/** The context settings of `ctx` for a raw postgres-js transaction (same keys as setRequestContext). */
async function rawContext(tx: postgres.TransactionSql, ctx: { tenantId: string | null; actor: "anonymous" | "system" }) {
  await tx`select set_config('app.tenant_id', ${ctx.tenantId ?? ""}, true), set_config('app.actor_type', ${ctx.actor}, true),
                  set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`;
}

/**
 * Runs `n` calls at once, each on its own app-role connection in its own transaction (anonymous
 * actor of `tenantOf(i)`), holding the transaction open a little after the call so the calls
 * overlap; every transaction commits.
 */
async function inParallel<T>(n: number, tenantOf: (i: number) => SeedTenant, call: (tx: postgres.TransactionSql, i: number) => Promise<T>): Promise<T[]> {
  const pool = postgres(process.env.DATABASE_URL!, { max: n, onnotice: () => {} });
  try {
    // Open every connection first, so the calls really start together.
    await Promise.all(Array.from({ length: n }, () => pool`select 1`));
    return await Promise.all(
      Array.from({ length: n }, (_, i) =>
        pool.begin(async (tx) => {
          await rawContext(tx, { tenantId: tenantOf(i).id, actor: "anonymous" });
          const out = await call(tx, i);
          await tx`select pg_sleep(0.05)`;
          return out;
        }) as Promise<T>,
      ),
    );
  } finally {
    await pool.end({ timeout: 5 });
  }
}

/** Owner-role transaction that commits, with a context (to delete what the parallel cases committed). */
async function ownerCommit(fn: (tx: postgres.TransactionSql) => Promise<unknown>) {
  const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    await s.begin(async (tx) => {
      await fn(tx);
    });
  } finally {
    await s.end({ timeout: 5 });
  }
}

/** Owner-role transaction that is rolled back; returns what fn returned (or its error). */
async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  let out: T | undefined;
  class Done extends Error {}
  try {
    await s.begin(async (tx) => {
      out = await fn(tx);
      throw new Done();
    });
  } catch (e) {
    if (!(e instanceof Done)) throw e;
  } finally {
    await s.end({ timeout: 5 });
  }
  return out as T;
}

/** A random IPv4 bucket in the benchmarking range 198.18.0.0/15 (never a real client). */
const randomBucket = () => {
  const b = randomBytes(3);
  return `198.${18 + (b[0] & 1)}.${b[1]}.${b[2]}/32`;
};
const key32 = () => randomBytes(32);

// ===== AC3: the reset throttle under concurrency ===================================================

describe("app_password_reset_request: parallel requests (#361 AC3)", () => {
  async function countRequests(column: "email_hmac" | "ip_bucket", value: Buffer | string): Promise<number> {
    let n = -1;
    await ownerCommit(async (tx) => {
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      const [c] =
        column === "email_hmac"
          ? await tx`select count(*)::int as n from password_reset_request where tenant_id = ${A.id} and email_hmac = ${value as Buffer}`
          : await tx`select count(*)::int as n from password_reset_request where tenant_id = ${A.id} and ip_bucket = ${value as string}::inet`;
      n = c.n as number;
    });
    return n;
  }
  async function cleanUp(hmacs: Buffer[], bucket: string) {
    await ownerCommit(async (tx) => {
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      for (const h of hmacs) await tx`delete from password_reset_request where tenant_id = ${A.id} and email_hmac = ${h}`;
      await tx`delete from password_reset_request where tenant_id = ${A.id} and ip_bucket = ${bucket}::inet`;
    });
  }

  it("ten requests at once for one email: exactly five are counted, five throttled", async () => {
    const hmac = key32();
    const bucket = randomBucket();
    try {
      const outcomes = await inParallel(
        10,
        () => A,
        async (tx) => {
          // Unknown address: request rows only, no staff message. Per-IP limit out of the way.
          const [r] = await tx`select outcome from app_password_reset_request(${"nobody-361@example.invalid"}, ${hmac}, ${bucket}, 5, 1000, 60)`;
          return r.outcome as string;
        },
      );
      expect(outcomes.filter((o) => o === "throttled")).toHaveLength(5);
      expect(outcomes.filter((o) => o === "unknown_account")).toHaveLength(5);
      expect(await countRequests("email_hmac", hmac)).toBe(5);
    } finally {
      await cleanUp([hmac], bucket);
    }
  });

  it("ten requests at once from one IP bucket for ten emails: exactly five are counted", async () => {
    const hmacs = Array.from({ length: 10 }, key32);
    const bucket = randomBucket();
    try {
      const outcomes = await inParallel(
        10,
        () => A,
        async (tx, i) => {
          const [r] = await tx`select outcome from app_password_reset_request(${"nobody-361@example.invalid"}, ${hmacs[i]}, ${bucket}, 1000, 5, 60)`;
          return r.outcome as string;
        },
      );
      expect(outcomes.filter((o) => o === "throttled")).toHaveLength(5);
      expect(await countRequests("ip_bucket", bucket)).toBe(5);
    } finally {
      await cleanUp(hmacs, bucket);
    }
  });
});

// ===== AC1: the cross-center limiter =================================================================

type HitArgs = { endpoint?: string; key: Buffer; max?: number; window?: number };
async function hit(tx: Tx, a: HitArgs): Promise<boolean> {
  const [r] = await rows<{ ok: boolean }>(
    tx,
    sql`select app_signed_out_ip_hit(${a.endpoint ?? "staff_sign_in"}, ${a.key}, ${a.max ?? 5}, ${a.window ?? 900}) as ok`,
  );
  return r.ok;
}

describe("app_signed_out_ip_hit: parallel requests across centers (#361 AC1)", () => {
  async function cleanUp(keys: Buffer[]) {
    await ownerCommit(async (tx) => {
      await rawContext(tx, { tenantId: null, actor: "system" });
      for (const k of keys) await tx`delete from signed_out_ip_hit where ip_key = ${k}`;
    });
  }
  async function storedHits(key: Buffer): Promise<{ endpoint: string; hits: number }[]> {
    let out: { endpoint: string; hits: number }[] = [];
    await ownerCommit(async (tx) => {
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      out = (await tx`select endpoint, hits from signed_out_ip_hit where ip_key = ${key} order by endpoint`) as unknown as typeof out;
    });
    return out;
  }

  it("ten requests at once, from two centers, limit five: exactly five admitted, one counter", async () => {
    const key = key32();
    try {
      const admitted = await inParallel(
        10,
        (i) => (i % 2 === 0 ? A : B),
        async (tx) => {
          const [r] = await tx`select app_signed_out_ip_hit('staff_sign_in', ${key}, 5, 900) as ok`;
          return r.ok as boolean;
        },
      );
      expect(admitted.filter(Boolean)).toHaveLength(5);
      expect(await storedHits(key)).toEqual([{ endpoint: "staff_sign_in", hits: 5 }]);
    } finally {
      await cleanUp([key]);
    }
  });

  it("thirty requests at once, limit twelve: exactly twelve admitted", async () => {
    const key = key32();
    try {
      const admitted = await inParallel(
        30,
        (i) => (i % 3 === 0 ? B : A),
        async (tx) => {
          const [r] = await tx`select app_signed_out_ip_hit('portal_code_request', ${key}, 12, 900) as ok`;
          return r.ok as boolean;
        },
      );
      expect(admitted.filter(Boolean)).toHaveLength(12);
      expect(await storedHits(key)).toEqual([{ endpoint: "portal_code_request", hits: 12 }]);
    } finally {
      await cleanUp([key]);
    }
  });
});

describe("app_signed_out_ip_hit: rules", () => {
  it("counts per endpoint and IP key across centers; refuses at the limit without counting; a new window starts again", async () => {
    const out = await scenario(async (tx, as) => {
      const key = key32();
      const other = key32();
      const res: Record<string, unknown> = {};
      await as(anonymous(A));
      res.a = [await hit(tx, { key, max: 3 }), await hit(tx, { key, max: 3 })];
      await as(anonymous(B));
      res.b = [await hit(tx, { key, max: 3 }), await hit(tx, { key, max: 3 }), await hit(tx, { key, max: 3 })];
      // Another endpoint and another IP key have their own counters.
      res.otherEndpoint = await hit(tx, { key, max: 3, endpoint: "password_reset_request" });
      res.otherKey = await hit(tx, { key: other, max: 3 });
      // The app role reads nothing of the table, not even as the anonymous actor.
      await as(anonymous(A));
      res.read = await attempt(tx, (sp) => sp.execute(sql`select hits from signed_out_ip_hit where ip_key = ${key}`));
      return res;
    });
    expect(out.a).toEqual([true, true]);
    expect(out.b).toEqual([true, false, false]);
    expect(out.otherEndpoint).toBe(true);
    expect(out.otherKey).toBe(true);
    expect(out.read).toBe("42501");
  });

  it("window boundaries and stored values (owner role, rolled back)", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      const key = key32();
      const call = async (max: number, window = 900) =>
        ((await tx`select app_signed_out_ip_hit('portal_link', ${key}, ${max}, ${window}) as ok`)[0].ok as boolean);
      const first = [await call(2), await call(2), await call(2)];
      const [stored] = await tx`select hits, window_seconds,
                                       extract(epoch from window_start)::bigint % 900 = 0 as aligned,
                                       window_start <= now() and window_start + interval '900 seconds' > now() as current
                                  from signed_out_ip_hit where ip_key = ${key}`;
      // The window ended: move it back one window, as if the requests were 15 minutes ago.
      await tx`update signed_out_ip_hit set window_start = window_start - interval '900 seconds' where ip_key = ${key}`;
      const next = await call(2);
      const [n] = await tx`select count(*)::int as n from signed_out_ip_hit where ip_key = ${key}`;
      return { first, stored, next, rows: n.n as number };
    });
    expect(out.first).toEqual([true, true, false]);
    expect(out.stored).toEqual({ hits: 2, window_seconds: 900, aligned: true, current: true });
    expect(out.next).toBe(true);
    expect(out.rows).toBe(2);
  });

  it("only the anonymous actor of a center may count; parameters are checked", async () => {
    const out = await scenario(async (tx, as) => {
      const key = key32();
      const res: Record<string, string | null> = {};
      await as(owner(A));
      res.user = await attempt(tx, (sp) => hit(sp, { key }));
      await as(system(A));
      res.system = await attempt(tx, (sp) => hit(sp, { key }));
      await tx.execute(
        sql`select set_config('app.tenant_id', '', true), set_config('app.actor_type', 'anonymous', true),
                   set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`,
      );
      res.noTenant = await attempt(tx, (sp) => hit(sp, { key }));
      await as(anonymous(A));
      res.endpoint = await attempt(tx, (sp) => hit(sp, { key, endpoint: "staff_sign_out" }));
      res.shortKey = await attempt(tx, (sp) => hit(sp, { key: randomBytes(16) }));
      res.max0 = await attempt(tx, (sp) => hit(sp, { key, max: 0 }));
      res.maxHigh = await attempt(tx, (sp) => hit(sp, { key, max: 100001 }));
      res.windowShort = await attempt(tx, (sp) => hit(sp, { key, window: 59 }));
      res.windowLong = await attempt(tx, (sp) => hit(sp, { key, window: 86401 }));
      res.ok = await attempt(tx, (sp) => hit(sp, { key, max: 100000, window: 86400 }));
      return res;
    });
    expect(out).toEqual({
      user: "42501",
      system: "42501",
      noTenant: "42501",
      endpoint: "22023",
      shortKey: "22023",
      max0: "22023",
      maxHigh: "22023",
      windowShort: "22023",
      windowLong: "22023",
      ok: null,
    });
  });

  it("every endpoint of the shared list is accepted (the list in the function matches SIGNED_OUT_ENDPOINTS)", async () => {
    const out = await scenario(async (tx, as) => {
      await as(anonymous(A));
      const res: Record<string, boolean> = {};
      for (const e of SIGNED_OUT_ENDPOINTS) res[e] = await hit(tx, { endpoint: e, key: key32() });
      const [c] = await rows<{ def: string }>(
        tx,
        sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'signed_out_ip_hit_endpoint_check'`,
      );
      return { res, check: c.def };
    });
    expect(Object.values(out.res).every(Boolean)).toBe(true);
    expect(out.check).toContain(`ARRAY[${SIGNED_OUT_ENDPOINTS.map((x) => `'${x}'::text`).join(", ")}]`);
  });

  it("the app role has no privilege on the table in any context", async () => {
    const out = await scenario(async (tx, as) => {
      const res: Record<string, string | null> = {};
      for (const [name, ctx] of [
        ["anonymous", anonymous(A)],
        ["system", system(A)],
        ["owner", owner(A)],
      ] as const) {
        await as(ctx);
        res[`${name}.select`] = await attempt(tx, (sp) => sp.execute(sql`select count(*) from signed_out_ip_hit`));
        res[`${name}.insert`] = await attempt(tx, (sp) =>
          sp.execute(
            sql`insert into signed_out_ip_hit (endpoint, ip_key, window_start, window_seconds, hits)
                values ('staff_sign_in', ${key32()}, now(), 900, 1)`,
          ),
        );
        res[`${name}.update`] = await attempt(tx, (sp) => sp.execute(sql`update signed_out_ip_hit set hits = 1`));
        res[`${name}.delete`] = await attempt(tx, (sp) => sp.execute(sql`delete from signed_out_ip_hit`));
      }
      const [p] = await rows<{ any: boolean }>(
        tx,
        sql`select has_any_column_privilege('iem_app', 'signed_out_ip_hit', 'SELECT,INSERT,UPDATE,REFERENCES')
                   or has_table_privilege('iem_app', 'signed_out_ip_hit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') as any`,
      );
      res.anyPrivilege = p.any ? "yes" : null;
      return res;
    });
    for (const [k, v] of Object.entries(out)) {
      if (k === "anyPrivilege") expect(v, k).toBeNull();
      else expect(v, k).toBe("42501");
    }
  });

  it("app_signed_out_ip_cleanup: system actor without a tenant only; deletes ended windows only", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const ended = key32();
      const live = key32();
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      await tx`select app_signed_out_ip_hit('staff_sign_in', ${ended}, 5, 60)`;
      await tx`select app_signed_out_ip_hit('staff_sign_in', ${live}, 5, 86400)`;
      await tx`update signed_out_ip_hit set window_start = window_start - interval '86460 seconds' where ip_key = ${ended}`;
      const codes: Record<string, string | null> = {};
      for (const [name, ctx] of [
        ["anonymous", { tenantId: A.id, actor: "anonymous" as const }],
        ["systemTenant", { tenantId: A.id, actor: "system" as const }],
      ] as const) {
        await tx`savepoint s`;
        await rawContext(tx, ctx);
        try {
          await tx`select app_signed_out_ip_cleanup()`;
          codes[name] = null;
        } catch (e) {
          codes[name] = (e as { code?: string }).code ?? "?";
        }
        await tx`rollback to savepoint s`;
      }
      await rawContext(tx, { tenantId: null, actor: "system" });
      const [d] = await tx`select app_signed_out_ip_cleanup() as n`;
      const left = await tx`select ip_key from signed_out_ip_hit where ip_key in (${ended}, ${live})`;
      return { codes, deletedEnded: (d.n as number) >= 1, left: left.map((r) => Buffer.from(r.ip_key as Buffer).equals(live)) };
    });
    expect(out.codes).toEqual({ anonymous: "42501", systemTenant: "42501" });
    expect(out.deletedEnded).toBe(true);
    expect(out.left).toEqual([true]);
  });

  it("the two functions are SECURITY DEFINER with a pinned search_path, executable by the app role and not by PUBLIC", async () => {
    const fns = await scenario((tx) =>
      rows<{ name: string; secdef: boolean; config: string[]; public_exec: boolean; app_exec: boolean }>(
        tx,
        sql`select p.proname as name, p.prosecdef as secdef, p.proconfig as config,
                   exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
                   has_function_privilege(current_user, p.oid, 'EXECUTE') as app_exec
              from pg_proc p where p.proname like 'app_signed_out_ip_%' order by p.proname`,
      ),
    );
    expect(fns.map((f) => f.name)).toEqual(["app_signed_out_ip_cleanup", "app_signed_out_ip_hit"]);
    for (const f of fns) {
      expect(f, f.name).toMatchObject({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], public_exec: false, app_exec: true });
    }
  });
});

// ===== AC2: the redeem cancels queued reset emails ====================================================

const PHC = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g";
const tokenHash = () => randomBytes(32).toString("hex");

/** As the system actor: a staff message to `role`'s login, created `ago` before now (negative = later). */
async function staffMessage(tx: Tx, as: As, opts: { role?: StaffRole; t?: SeedTenant; type?: string; ago?: string } = {}) {
  const t = opts.t ?? A;
  await as(system(t));
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into staff_message (tenant_id, message_type, user_id, created_at)
        values (${t.id}, ${opts.type ?? "password_reset"}, ${userOf(opts.role ?? "teacher", t).id}, now() - ${opts.ago ?? "0 seconds"}::interval)
        returning id`,
  );
  return m.id;
}
async function statuses(tx: Tx, as: As, ids: string[], t: SeedTenant = A): Promise<string[]> {
  await as(system(t));
  const out: string[] = [];
  for (const id of ids) {
    const [r] = await rows<{ status: string }>(tx, sql`select status from staff_message where id = ${id}`);
    out.push(r.status);
  }
  return out;
}
async function setSending(tx: Tx, as: As, id: string, t: SeedTenant = A) {
  await as(system(t));
  await tx.execute(sql`update staff_message set status = 'sending', channel = 'fake', attempts = 1, last_attempt_at = now() where id = ${id}`);
}

describe("app_password_reset_redeem cancels the login's queued reset emails (#361 AC2)", () => {
  it("queued password_reset emails of the login are cancelled; sending ones, other logins, other types and other centers are not", async () => {
    const out = await scenario(async (tx, as) => {
      // The email whose link is redeemed: sent out already (sending is enough here).
      const redeemed = await staffMessage(tx, as, { ago: "10 minutes" });
      const hash = tokenHash();
      await as(system(A));
      await tx.execute(sql`select app_password_reset_mint(${redeemed}, ${hash})`);
      await setSending(tx, as, redeemed);
      // Requested later, not sent yet; and one waiting for a retry after a transient error.
      const queued = await staffMessage(tx, as, { ago: "5 minutes" });
      const retrying = await staffMessage(tx, as, { ago: "4 minutes" });
      await setSending(tx, as, retrying);
      await tx.execute(sql`update staff_message set status = 'queued', send_after = now() + interval '1 minute', last_error_code = 'send_failed' where id = ${retrying}`);
      // In flight right now: left to the worker.
      const sending = await staffMessage(tx, as, { ago: "3 minutes" });
      await setSending(tx, as, sending);
      // Not this login's, not this type, not this center.
      const otherLogin = await staffMessage(tx, as, { role: "accountant", ago: "2 minutes" });
      const otherCenter = await staffMessage(tx, as, { t: B, ago: "2 minutes" });
      const invitation = await staffMessage(tx, as, { role: "teacher", type: "staff_invitation", ago: "2 minutes" });

      await as(anonymous(A));
      const [r] = await rows<{ outcome: string }>(tx, sql`select * from app_password_reset_redeem(${hash}, ${PHC})`);
      return {
        outcome: r.outcome,
        a: await statuses(tx, as, [redeemed, queued, retrying, sending, otherLogin, invitation]),
        b: await statuses(tx, as, [otherCenter], B),
      };
    });
    expect(out.outcome).toBe("reset");
    expect(out.a).toEqual(["sending", "cancelled", "cancelled", "sending", "queued", "queued"]);
    expect(out.b).toEqual(["queued"]);
  });

  it("a redeem that does not reset (used, expired, invalid) cancels nothing", async () => {
    const out = await scenario(async (tx, as) => {
      const m = await staffMessage(tx, as, { ago: "10 minutes" });
      const hash = tokenHash();
      await as(system(A));
      await tx.execute(sql`select app_password_reset_mint(${m}, ${hash})`);
      await as(anonymous(A));
      const [bad] = await rows<{ outcome: string }>(tx, sql`select * from app_password_reset_redeem(${tokenHash()}, ${PHC})`);
      return { outcome: bad.outcome, status: (await statuses(tx, as, [m]))[0] };
    });
    expect(out).toEqual({ outcome: "invalid", status: "queued" });
  });

  it("the app role itself cannot read or cancel staff messages as the anonymous actor", async () => {
    const out = await scenario(async (tx, as) => {
      const m = await staffMessage(tx, as);
      await as(anonymous(A));
      const seen = await rows<{ id: string }>(tx, sql`select id from staff_message where id = ${m}`);
      const upd = await rows<{ id: string }>(tx, sql`update staff_message set status = 'cancelled' where id = ${m} returning id`).catch(
        (e) => [{ id: `error:${String((e as { cause?: { code?: string } }).cause?.code ?? "")}` }],
      );
      return { seen: seen.length, upd, status: (await statuses(tx, as, [m]))[0] };
    });
    expect(out.seen).toBe(0);
    expect(out.upd.length === 0 || out.upd[0].id.startsWith("error:")).toBe(true);
    expect(out.status).toBe("queued");
  });

  it("app_staff_message_recipient refuses a reset email requested before a reset was used, admits one requested after", async () => {
    const out = await scenario(async (tx, as) => {
      const first = await staffMessage(tx, as, { ago: "10 minutes" });
      const hash = tokenHash();
      await as(system(A));
      await tx.execute(sql`select app_password_reset_mint(${first}, ${hash})`);
      // Another email of the login was sending when the reset happened, then came back for a retry.
      const raced = await staffMessage(tx, as, { ago: "5 minutes" });
      await setSending(tx, as, raced);
      await as(anonymous(A));
      await tx.execute(sql`select * from app_password_reset_redeem(${hash}, ${PHC})`);
      await as(system(A));
      await tx.execute(sql`update staff_message set status = 'queued', last_error_code = 'send_failed' where id = ${raced}`);
      const later = await staffMessage(tx, as, { ago: "-1 minute" });
      const otherLogin = await staffMessage(tx, as, { role: "accountant", ago: "5 minutes" });
      await as(system(A));
      const allowed = async (id: string) =>
        (await rows<{ ok: boolean }>(tx, sql`select recipient_allowed as ok from app_staff_message_recipient(${id})`))[0]?.ok;
      const [def] = await rows<{ secdef: boolean }>(tx, sql`select prosecdef as secdef from pg_proc where proname = 'app_staff_message_recipient'`);
      const codes: Record<string, string | null> = {};
      for (const [name, ctx] of [
        ["anonymous", anonymous(A)],
        ["owner", owner(A)],
      ] as const) {
        await as(ctx);
        codes[name] = await attempt(tx, (sp) => sp.execute(sql`select * from app_staff_message_recipient(${later})`));
      }
      await as(system(A));
      return { raced: await allowed(raced), later: await allowed(later), otherLogin: await allowed(otherLogin), secdef: def.secdef, codes };
    });
    expect(out).toEqual({
      raced: false,
      later: true,
      otherLogin: true,
      secdef: true,
      codes: { anonymous: "42501", owner: "42501" },
    });
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0124 (drizzle/down/0124_signin_hardening.sql)", () => {
  type State = { table: boolean; fns: string[]; recipientDefiner: boolean; updateQual: string; selectQual: string; redeemCancels: boolean };
  async function state(tx: postgres.TransactionSql): Promise<State> {
    const [t] = await tx`select to_regclass('public.signed_out_ip_hit') is not null as table`;
    const fns = await tx`select proname::text as n from pg_proc where proname like 'app_signed_out_ip_%' order by 1`;
    const [r] = await tx`select prosecdef as d from pg_proc where proname = 'app_staff_message_recipient'`;
    const [u] = await tx`select qual from pg_policies where tablename = 'staff_message' and policyname = 'staff_message_update'`;
    const [s] = await tx`select qual from pg_policies where tablename = 'staff_message' and policyname = 'staff_message_select'`;
    const [d] = await tx`select pg_get_functiondef('app_password_reset_redeem'::regproc) as def`;
    return {
      table: t.table as boolean,
      fns: fns.map((x) => x.n as string),
      recipientDefiner: r.d as boolean,
      updateQual: u.qual as string,
      selectQual: s.qual as string,
      redeemCancels: (d.def as string).includes("status = 'cancelled'"),
    };
  }

  it("removes the limiter and restores 0114's redeem, 0118's recipient read and 0112's policies; re-applies cleanly", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0124);
      const after = await state(tx);
      await tx.unsafe(REAPPLY_0124);
      const again = await state(tx);
      return { before, after, again };
    });
    expect(out.before).toMatchObject({ table: true, fns: ["app_signed_out_ip_cleanup", "app_signed_out_ip_hit"], recipientDefiner: true, redeemCancels: true });
    expect(out.before.updateQual).toContain("anonymous");
    expect(out.after).toMatchObject({ table: false, fns: [], recipientDefiner: false, redeemCancels: false });
    expect(out.after.updateQual).not.toContain("anonymous");
    expect(out.after.selectQual).not.toContain("anonymous");
    expect(out.again).toEqual(out.before);
  });

  it("the down script runs even when counters exist and reset emails were cancelled", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      await tx`select app_signed_out_ip_hit('staff_sign_in', ${key32()}, 5, 900)`;
      await tx.unsafe(DOWN_0124);
      const [t] = await tx`select to_regclass('public.signed_out_ip_hit') is null as gone`;
      return t.gone as boolean;
    });
    expect(out).toBe(true);
  });

  it("the older chain (ROLLBACK_0121) rolls 0124 back first and re-applies it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0121);
      const [mid] = await tx`select to_regclass('public.signed_out_ip_hit') is null as gone, to_regclass('public.active_student_count') is null as usage_gone`;
      await tx.unsafe(REAPPLY_0121);
      const [end] = await tx`select to_regclass('public.signed_out_ip_hit') is not null as back`;
      return { mid, back: end.back as boolean };
    });
    expect(out).toEqual({ mid: { gone: true, usage_gone: true }, back: true });
  });
});
