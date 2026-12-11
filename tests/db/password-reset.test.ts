// Staff password reset (issue #179, migration 0114, ADR 0004 §9) against the database, as the APP
// role: the two tables are reachable only through the five definers (no direct read or write in
// any context), the anonymous request path (throttle per email HMAC and per IP bucket, the same
// observable outcome for unknown, inactive and active emails, a staff_message for an active login
// only), the worker's minter (system only, one live link per login, 60 minutes), the check and
// the redeem (single use, expiry, replaced links, inactive logins, other centers, every session
// of the login ended, the credential set), the cleanup, the guard and the rollback. Every case
// runs in one transaction that is rolled back.
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import {
  PASSWORD_RESET_REQUEST_OUTCOMES,
  PASSWORD_RESET_TOKEN_END_REASONS,
  PASSWORD_RESET_TTL_MINUTES,
  type StaffRole,
} from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { validateAuditMetadata } from "@/lib/audit/metadata";
import { hashPassword } from "@/lib/auth/password";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0112, ROLLBACK_0112 } from "./rollback-0112";
import { REAPPLY_0113, ROLLBACK_0113 } from "./rollback-0113";
import { CLEAR_0114, DOWN_0114, REAPPLY_0114, ROLLBACK_0114, UP_0114 } from "./rollback-0114";
import { REAPPLY_0115, ROLLBACK_0115 } from "./rollback-0115";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
const anonymous = (t: SeedTenant = A): RequestContext => ({
  actorType: "anonymous",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: [],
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

/** Owner-role transaction (rolled back) with a request context, for backdating rows. */
async function ownerScenario<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  let out: T | undefined;
  class Done extends Error {}
  try {
    await owner.begin(async (tx) => {
      out = await fn(tx);
      throw new Done();
    });
  } catch (e) {
    if (!(e instanceof Done)) throw e;
  } finally {
    await owner.end({ timeout: 5 });
  }
  return out as T;
}
async function ownerContext(tx: postgres.TransactionSql, tenantId: string, actor: "anonymous" | "system") {
  await tx.unsafe(
    `select set_config('app.tenant_id', '${tenantId}', true), set_config('app.actor_type', '${actor}', true),
            set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`,
  );
}

/** A stand-in for emailHmac(): 32 bytes, distinct per label. */
const hmac = (label: string) => Buffer.from(label.padEnd(32, ".").slice(0, 32));
const tokenHash = () => randomBytes(32).toString("hex");
const PHC = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g";

type RequestRow = { outcome: string; user_id: string | null; staff_message_id: string | null };
async function request(
  tx: Tx,
  input: { email: string; hmac: Buffer; bucket?: string | null; max?: number; maxIp?: number; window?: number },
): Promise<RequestRow> {
  const [r] = await rows<RequestRow>(
    tx,
    sql`select * from app_password_reset_request(${input.email}, ${input.hmac}, ${input.bucket ?? null},
                                                  ${input.max ?? 5}, ${input.maxIp ?? 5}, ${input.window ?? 60})`,
  );
  return r;
}

/** As the system actor: a queued password_reset staff message to `role`'s login. */
async function queuedReset(tx: Tx, as: As, role: StaffRole = "teacher", t: SeedTenant = A, type = "password_reset") {
  await as(system(t));
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into staff_message (tenant_id, message_type, user_id) values (${t.id}, ${type}, ${userOf(role, t).id}) returning id`,
  );
  return m.id;
}
async function mint(tx: Tx, messageId: string, hash: string): Promise<Date> {
  const [r] = await rows<{ e: Date | string }>(tx, sql`select app_password_reset_mint(${messageId}, ${hash}) as e`);
  return new Date(r.e);
}
async function check(tx: Tx, hash: string): Promise<string> {
  const [r] = await rows<{ o: string }>(tx, sql`select app_password_reset_check(${hash}) as o`);
  return r.o;
}
type RedeemRow = { outcome: string; user_id: string | null; sessions_ended: number };
async function redeem(tx: Tx, hash: string, phc = PHC): Promise<RedeemRow> {
  const [r] = await rows<RedeemRow>(tx, sql`select * from app_password_reset_redeem(${hash}, ${phc})`);
  return r;
}
async function txNow(tx: Tx): Promise<Date> {
  const [r] = await rows<{ n: Date | string }>(tx, sql`select now() as n`);
  return new Date(r.n);
}

describe("password reset: shape and lists", () => {
  it("the end-reason CHECK equals the shared constant; the outcome lists are what the functions return", async () => {
    const out = await scenario(async (tx) => {
      const [c] = await rows<{ def: string }>(
        tx,
        sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'password_reset_token_end_reason_check'`,
      );
      const [f] = await rows<{ def: string }>(tx, sql`select pg_get_functiondef('app_password_reset_request'::regproc) as def`);
      const [m] = await rows<{ def: string }>(tx, sql`select pg_get_functiondef('app_password_reset_mint'::regproc) as def`);
      return { check: c.def, request: f.def, mint: m.def };
    });
    expect(out.check).toContain(`ARRAY[${PASSWORD_RESET_TOKEN_END_REASONS.map((x) => `'${x}'::text`).join(", ")}]`);
    for (const o of PASSWORD_RESET_REQUEST_OUTCOMES) expect(out.request).toContain(`'${o}'::text`);
    expect(out.mint).toContain(`interval '${PASSWORD_RESET_TTL_MINUTES} minutes'`);
  });

  it("the five functions are SECURITY DEFINER with a pinned search_path, executable by the app role and not by PUBLIC", async () => {
    const fns = await scenario((tx) =>
      rows<{ name: string; secdef: boolean; config: string[]; public_exec: boolean; app_exec: boolean }>(
        tx,
        sql`select p.proname as name, p.prosecdef as secdef, p.proconfig as config,
                   exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
                   has_function_privilege(current_user, p.oid, 'EXECUTE') as app_exec
              from pg_proc p where p.proname like 'app_password_reset_%' order by p.proname`,
      ),
    );
    expect(fns.map((f) => f.name)).toEqual([
      "app_password_reset_check",
      "app_password_reset_cleanup",
      "app_password_reset_mint",
      "app_password_reset_redeem",
      "app_password_reset_request",
    ]);
    for (const f of fns) {
      expect(f, f.name).toMatchObject({
        secdef: true,
        config: ["search_path=pg_catalog, public, pg_temp"],
        public_exec: false,
        app_exec: true,
      });
    }
  });

  it("stores no email, password or token in clear", async () => {
    const cols = await scenario(async (tx) =>
      (
        await rows<{ c: string }>(
          tx,
          sql`select c.relname || '.' || a.attname as c from pg_attribute a join pg_class c on c.oid = a.attrelid
               where c.relname in ('password_reset_token', 'password_reset_request') and a.attnum > 0
                 and not a.attisdropped order by 1`,
        )
      ).map((r) => r.c),
    );
    expect(cols.filter((c) => /\.(email|token|password|ip)$/.test(c))).toEqual([]);
    expect(cols).toContain("password_reset_request.email_hmac");
    expect(cols).toContain("password_reset_token.token_hash");
  });

  it("audit metadata: an outcome or a count only; an email or a token is dropped", () => {
    expect(validateAuditMetadata("auth.password_reset_requested", { outcome: "queued" }).dropped).toEqual([]);
    expect(validateAuditMetadata("auth.password_reset", { devicesSignedOut: 2 }).dropped).toEqual([]);
    expect(
      validateAuditMetadata("auth.password_reset_requested", { outcome: "queued", email: "x@example.test" }).dropped,
    ).toEqual(["email"]);
    expect(validateAuditMetadata("auth.password_reset", { devicesSignedOut: 1, token: "abc" }).dropped).toEqual(["token"]);
  });
});

describe("password reset tables: no direct access by the app role", () => {
  for (const [name, ctx] of [
    ["anonymous", anonymous()],
    ["system", system()],
    ["owner", staff("owner")],
    ["teacher", staff("teacher")],
  ] as const) {
    it(`${name}: reads no row (even after rows exist) and cannot write either table`, async () => {
      const out = await scenario(async (tx, as) => {
        // Rows of this tenant through the definers.
        const msg = await queuedReset(tx, as);
        await mint(tx, msg, tokenHash());
        await as(anonymous());
        await request(tx, { email: userOf("teacher").email, hmac: hmac("direct") });
        await as(ctx);
        const [n] = await rows<{ t: number; r: number }>(
          tx,
          sql`select (select count(*)::int from password_reset_token) as t, (select count(*)::int from password_reset_request) as r`,
        );
        return {
          visible: n,
          readHash: await attempt(tx, (sp) => sp.execute(sql`select token_hash from password_reset_token`)),
          insertToken: await attempt(tx, (sp) =>
            sp.execute(sql`insert into password_reset_token (tenant_id, user_id, staff_message_id, token_hash, expires_at)
                           values (${A.id}, ${userOf("teacher").id}, ${msg}, ${tokenHash()}, now() + interval '1 hour')`),
          ),
          updateToken: await attempt(tx, (sp) => sp.execute(sql`update password_reset_token set ended_at = now()`)),
          deleteToken: await attempt(tx, (sp) => sp.execute(sql`delete from password_reset_token`)),
          insertRequest: await attempt(tx, (sp) =>
            sp.execute(sql`insert into password_reset_request (tenant_id, email_hmac) values (${A.id}, ${hmac("x")})`),
          ),
          deleteRequest: await attempt(tx, (sp) => sp.execute(sql`delete from password_reset_request`)),
        };
      });
      // The anonymous actor counts rows by tenant_id (isolation suites); nobody else sees one.
      expect(out.visible.t > 0 && out.visible.r > 0).toBe(name === "anonymous");
      expect({ ...out, visible: undefined }).toEqual({
        visible: undefined,
        readHash: "42501",
        insertToken: "42501",
        updateToken: "42501",
        deleteToken: "42501",
        insertRequest: "42501",
        deleteRequest: "42501",
      });
    });
  }

  it("the anonymous actor cannot file a staff_message itself (only app_password_reset_request can)", async () => {
    const code = await scenario(async (tx, as) => {
      await as(anonymous());
      return attempt(tx, (sp) =>
        sp.execute(
          sql`insert into staff_message (id, tenant_id, message_type, user_id)
              values (gen_random_uuid(), ${A.id}, 'password_reset', ${userOf("teacher").id})`,
        ),
      );
    });
    expect(code).toBe("42501");
  });
});

describe("app_password_reset_request (AC1, AC3)", () => {
  it("an active login gets a queued password_reset staff message; unknown and inactive emails get none", async () => {
    const out = await scenario(async (tx, as) => {
      const teacher = userOf("teacher");
      // Only the owner changes a login (0118).
      await as(staff("owner"));
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${userOf("accountant").id}`);
      await as(anonymous());
      const active = await request(tx, { email: `  ${teacher.email.toUpperCase()} `, hmac: hmac("active") });
      const unknown = await request(tx, { email: "nobody@mau-a.example", hmac: hmac("unknown") });
      const disabled = await request(tx, { email: userOf("accountant").email, hmac: hmac("disabled") });
      const otherCenter = await request(tx, { email: userOf("teacher", B).email, hmac: hmac("other") });
      const empty = await request(tx, { email: "", hmac: hmac("empty") });
      await as(system());
      const messages = await rows<{ id: string; message_type: string; user_id: string; status: string; requested_by: string | null }>(
        tx,
        sql`select id, message_type, user_id, status, requested_by from staff_message
             where created_at = now() order by created_at`,
      );
      return { active, unknown, disabled, otherCenter, empty, messages };
    });
    expect(out.active).toMatchObject({ outcome: "queued", user_id: userOf("teacher").id });
    expect(out.unknown).toEqual({ outcome: "unknown_account", user_id: null, staff_message_id: null });
    expect(out.disabled).toEqual({ outcome: "not_active", user_id: userOf("accountant").id, staff_message_id: null });
    expect(out.otherCenter).toEqual({ outcome: "unknown_account", user_id: null, staff_message_id: null });
    expect(out.empty).toEqual({ outcome: "unknown_account", user_id: null, staff_message_id: null });
    expect(out.messages).toEqual([
      {
        id: out.active.staff_message_id,
        message_type: "password_reset",
        user_id: userOf("teacher").id,
        status: "queued",
        requested_by: null,
      },
    ]);
  });

  it("no existence leak: what the anonymous actor can observe is the same for a known and an unknown email", async () => {
    const observe = (email: string) =>
      scenario(async (tx, as) => {
        await as(anonymous());
        const seen: unknown[] = [];
        for (let i = 0; i < 6; i++) {
          const r = await request(tx, { email, hmac: hmac(`same-${email}`) });
          const [v] = await rows<{ m: number; t: number; r: number }>(
            tx,
            sql`select (select count(*)::int from staff_message) as m, (select count(*)::int from password_reset_token) as t,
                       (select count(*)::int from password_reset_request) as r`,
          );
          seen.push({ throttled: r.outcome === "throttled", ...v });
        }
        return seen;
      });
    const known = await observe(userOf("teacher").email);
    const unknown = await observe("nobody@mau-a.example");
    expect(known).toEqual(unknown);
    expect(known.map((x) => (x as { throttled: boolean }).throttled)).toEqual([false, false, false, false, false, true]);
  });

  it("throttles the 6th request per email HMAC in the window, whatever the IP; other emails and other centers are not affected", async () => {
    const out = await scenario(async (tx, as) => {
      await as(anonymous());
      const email = userOf("teacher").email;
      const outcomes: string[] = [];
      for (let i = 0; i < 6; i++) {
        outcomes.push((await request(tx, { email, hmac: hmac("per-email"), bucket: `10.0.0.${i + 1}/32` })).outcome);
      }
      const otherEmail = (await request(tx, { email: userOf("owner").email, hmac: hmac("per-email-2") })).outcome;
      await as(anonymous(B));
      const otherCenter = (await request(tx, { email, hmac: hmac("per-email") })).outcome;
      await as(system());
      const [m] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from staff_message where user_id = ${userOf("teacher").id} and created_at = now()`,
      );
      return { outcomes, otherEmail, otherCenter, messages: m.n };
    });
    expect(out.outcomes).toEqual(["queued", "queued", "queued", "queued", "queued", "throttled"]);
    expect(out.otherEmail).toBe("queued");
    expect(out.otherCenter).toBe("unknown_account");
    expect(out.messages).toBe(5);
  });

  it("throttles the 6th request per IP bucket (IPv4 address, IPv6 /64) across emails; no IP means no per-IP count", async () => {
    const out = await scenario(async (tx, as) => {
      await as(anonymous());
      const run = async (bucket: string | null, prefix: string) => {
        const o: string[] = [];
        for (let i = 0; i < 6; i++) o.push((await request(tx, { email: `x${i}@mau-a.example`, hmac: hmac(`${prefix}${i}`), bucket })).outcome);
        return o;
      };
      return {
        v4: await run("203.0.113.7/32", "v4-"),
        v6: await run("2001:db8:1:2::/64", "v6-"),
        none: await run(null, "none-"),
        otherV4: (await request(tx, { email: "y@mau-a.example", hmac: hmac("other-ip"), bucket: "203.0.113.8/32" })).outcome,
      };
    });
    const five = ["unknown_account", "unknown_account", "unknown_account", "unknown_account", "unknown_account"];
    expect(out.v4).toEqual([...five, "throttled"]);
    expect(out.v6).toEqual([...five, "throttled"]);
    expect(out.none).toEqual([...five, "unknown_account"]);
    expect(out.otherV4).toBe("unknown_account");
  });

  it("requests older than the window no longer count; throttled requests are not recorded", async () => {
    const out = await ownerScenario(async (tx) => {
      await ownerContext(tx, A.id, "anonymous");
      const h = hmac("window");
      const call = async () =>
        (
          await tx.unsafe(`select outcome from app_password_reset_request('w@mau-a.example', $1, null, 5, 5, 60)`, [h])
        )[0].outcome as string;
      const first: string[] = [];
      for (let i = 0; i < 7; i++) first.push(await call());
      const [{ n }] = await tx.unsafe(`select count(*)::int as n from password_reset_request where email_hmac = $1`, [h]);
      await tx.unsafe(`alter table password_reset_request no force row level security`);
      await tx.unsafe(`update password_reset_request set created_at = now() - interval '61 minutes' where email_hmac = $1`, [h]);
      await tx.unsafe(`alter table password_reset_request force row level security`);
      return { first, recorded: n as number, later: await call() };
    });
    expect(out.first.slice(5)).toEqual(["throttled", "throttled"]);
    expect(out.recorded).toBe(5);
    expect(out.later).toBe("unknown_account");
  });

  it("refuses other actors (42501), a malformed HMAC, bucket or limits (22023)", async () => {
    const out = await scenario(async (tx, as) => {
      const call = (bucket: string | null, h: Buffer = hmac("bad"), max = 5) =>
        attempt(tx, (sp) =>
          sp.execute(sql`select * from app_password_reset_request('a@mau-a.example', ${h}, ${bucket}, ${max}, 5, 60)`),
        );
      const codes: Record<string, string | null> = {};
      for (const [name, c] of [
        ["system", system()],
        ["owner", staff("owner")],
      ] as const) {
        await as(c);
        codes[name] = await call(null);
      }
      await as(anonymous());
      codes.shortHmac = await call(null, Buffer.from("short"));
      codes.v6Address = await call("2001:db8:1:2::5/64");
      codes.v6Spelling = await call("2001:0db8:1:2::/64");
      codes.v4NoMask = await call("10.0.0.1");
      codes.limits = await call(null, hmac("bad"), 0);
      codes.ok = await call("::ffff:10.0.0.1/128");
      return codes;
    });
    expect(out).toEqual({
      system: "42501",
      owner: "42501",
      shortHmac: "22023",
      v6Address: "22023",
      v6Spelling: "22023",
      v4NoMask: "22023",
      limits: "22023",
      ok: null,
    });
  });
});

describe("app_password_reset_mint (the worker's minter)", () => {
  it("stores the hash for 60 minutes; a retry of the message, or a newer message, ends the earlier link", async () => {
    const out = await scenario(async (tx, as) => {
      const m1 = await queuedReset(tx, as);
      const m2 = await queuedReset(tx, as);
      const [h1, h2, h3] = [tokenHash(), tokenHash(), tokenHash()];
      const now = await txNow(tx);
      const e1 = await mint(tx, m1, h1);
      await mint(tx, m1, h2); // retry of the same message
      await as(anonymous());
      const afterRetry = [await check(tx, h1), await check(tx, h2)];
      await as(system());
      await mint(tx, m2, h3); // a newer request's email
      await as(anonymous());
      const afterNewer = [await check(tx, h2), await check(tx, h3)];
      return { ttl: (e1.getTime() - now.getTime()) / 60000, afterRetry, afterNewer };
    });
    expect(out.ttl).toBe(PASSWORD_RESET_TTL_MINUTES);
    expect(out.afterRetry).toEqual(["expired", "valid"]);
    expect(out.afterNewer).toEqual(["expired", "valid"]);
  });

  it("only for a queued password_reset to an active login of this center, by the system actor", async () => {
    const out = await scenario(async (tx, as) => {
      const invitation = await queuedReset(tx, as, "teacher", A, "staff_invitation");
      const ofB = await queuedReset(tx, as, "teacher", B);
      const sent = await queuedReset(tx, as, "owner");
      await tx.execute(
        sql`update staff_message set status = 'sent', channel = 'fake', attempts = 1, last_attempt_at = now(), cost_vnd = 0, sent_at = now() where id = ${sent}`,
      );
      const disabled = await queuedReset(tx, as, "accountant");
      await as(staff("owner"));
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${userOf("accountant").id}`);
      const ok = await queuedReset(tx, as, "teacher");
      await as(system());
      const codes: Record<string, string | null> = {
        invitation: await attempt(tx, (sp) => mint(sp, invitation, tokenHash())),
        otherCenter: await attempt(tx, (sp) => mint(sp, ofB, tokenHash())),
        sent: await attempt(tx, (sp) => mint(sp, sent, tokenHash())),
        disabled: await attempt(tx, (sp) => mint(sp, disabled, tokenHash())),
        badHash: await attempt(tx, (sp) => mint(sp, ok, "ABC")),
      };
      for (const [name, c] of [
        ["anonymous", anonymous()],
        ["owner", staff("owner")],
      ] as const) {
        await as(c);
        codes[name] = await attempt(tx, (sp) => mint(sp, ok, tokenHash()));
      }
      await as(system());
      codes.ok = await attempt(tx, (sp) => mint(sp, ok, tokenHash()));
      return codes;
    });
    expect(out).toEqual({
      invitation: "P0002",
      otherCenter: "P0002",
      sent: "P0002",
      disabled: "P0002",
      badHash: "22023",
      anonymous: "42501",
      owner: "42501",
      ok: null,
    });
  });
});

describe("app_password_reset_check / app_password_reset_redeem (AC1, AC2)", () => {
  it("sets the password once, ends every session of the login (not others'), and the link is then used", async () => {
    const teacher = userOf("teacher");
    const out = await scenario(async (tx, as) => {
      const m = await queuedReset(tx, as);
      const h = tokenHash();
      await mint(tx, m, h);
      await as(anonymous());
      for (const [u, n] of [
        [teacher.id, 2],
        [userOf("owner").id, 1],
      ] as const) {
        for (let i = 0; i < n; i++) {
          await tx.execute(
            sql`insert into session (token_hash, tenant_id, user_id, auth_method, idle_expires_at, expires_at)
                values (${tokenHash()}, ${A.id}, ${u}, 'password', now() + interval '1 day', now() + interval '2 days')`,
          );
        }
      }
      const [o] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from session where user_id <> ${teacher.id}`);
      const real = await hashPassword("mat-khau-moi-rat-dai");
      const before = await check(tx, h);
      const first = await redeem(tx, h, real);
      const [cred] = await rows<{ password_hash: string; changed_now: boolean }>(
        tx,
        sql`select password_hash, password_changed_at = now() as changed_now from user_credential where user_id = ${teacher.id}`,
      );
      const [s] = await rows<{ mine: number; others: number }>(
        tx,
        sql`select count(*) filter (where user_id = ${teacher.id})::int as mine,
                   count(*) filter (where user_id <> ${teacher.id})::int as others from session`,
      );
      const second = await redeem(tx, h);
      return {
        before,
        first,
        cred: { same: cred.password_hash === real, changedNow: cred.changed_now },
        s: { mine: s.mine, othersKept: s.others === o.n && o.n >= 1 },
        second,
        after: await check(tx, h),
      };
    });
    expect(out.before).toBe("valid");
    expect(out.first).toEqual({ outcome: "reset", user_id: teacher.id, sessions_ended: 2 });
    expect(out.cred).toEqual({ same: true, changedNow: true });
    expect(out.s).toEqual({ mine: 0, othersKept: true });
    expect(out.second).toEqual({ outcome: "used", user_id: null, sessions_ended: 0 });
    expect(out.after).toBe("used");
  });

  it("after a reset the login has no live link, and a later request mints a working one", async () => {
    const out = await scenario(async (tx, as) => {
      const m1 = await queuedReset(tx, as);
      const h1 = tokenHash();
      await mint(tx, m1, h1);
      await as(anonymous());
      await redeem(tx, h1);
      const m2 = await queuedReset(tx, as);
      const h2 = tokenHash();
      await mint(tx, m2, h2);
      await as(anonymous());
      return [await check(tx, h1), await check(tx, h2), (await redeem(tx, h2)).outcome];
    });
    expect(out).toEqual(["used", "valid", "reset"]);
  });

  it("a replaced link, an expired link, a disabled login, another center's link and an unknown hash set nothing", async () => {
    const teacher = userOf("teacher");
    const out = await ownerScenario(async (tx) => {
      await ownerContext(tx, A.id, "system");
      const msg = async (role: StaffRole, t: SeedTenant = A) => {
        const [r] = await tx.unsafe(
          `insert into staff_message (tenant_id, message_type, user_id) values ($1, 'password_reset', $2) returning id`,
          [t.id, userOf(role, t).id],
        );
        return r.id as string;
      };
      const mintAs = (m: string, h: string) => tx.unsafe(`select app_password_reset_mint($1, $2)`, [m, h]);
      const [replaced, current, expired, disabled, ofB] = [tokenHash(), tokenHash(), tokenHash(), tokenHash(), tokenHash()];
      await mintAs(await msg("teacher"), replaced);
      await mintAs(await msg("teacher"), current);
      // An expired link of another login (backdated as the owner role, RLS lifted).
      const em = await msg("owner");
      await tx.unsafe(`alter table password_reset_token no force row level security`);
      await tx.unsafe(
        `insert into password_reset_token (tenant_id, user_id, staff_message_id, token_hash, expires_at, created_at)
         values ($1, $2, $3, $4, now() - interval '1 minute', now() - interval '61 minutes')`,
        [A.id, userOf("owner").id, em, expired],
      );
      await tx.unsafe(`alter table password_reset_token force row level security`);
      await mintAs(await msg("accountant"), disabled);
      await tx.unsafe(`update app_user set status = 'disabled' where id = $1`, [userOf("accountant").id]);
      await ownerContext(tx, B.id, "system");
      await mintAs(await msg("teacher", B), ofB);

      await ownerContext(tx, A.id, "anonymous");
      const hashBefore = (await tx.unsafe(`select password_hash from user_credential where user_id = $1`, [teacher.id]))[0]
        .password_hash as string;
      const both = async (h: string) => {
        const c = (await tx.unsafe(`select app_password_reset_check($1) as o`, [h]))[0].o as string;
        const r = (await tx.unsafe(`select outcome from app_password_reset_redeem($1, $2)`, [h, PHC]))[0].outcome as string;
        return [c, r];
      };
      const res = {
        replaced: await both(replaced),
        expired: await both(expired),
        disabled: await both(disabled),
        otherCenter: await both(ofB),
        unknown: await both(tokenHash()),
        malformed: await both("not-a-hash"),
      };
      const hashAfter = (await tx.unsafe(`select password_hash from user_credential where user_id = $1`, [teacher.id]))[0]
        .password_hash as string;
      await ownerContext(tx, B.id, "anonymous");
      const ofBInB = (await tx.unsafe(`select app_password_reset_check($1) as o`, [ofB]))[0].o as string;
      return { ...res, teacherUnchanged: hashBefore === hashAfter, ofBInB };
    });
    expect(out).toEqual({
      replaced: ["expired", "expired"],
      expired: ["expired", "expired"],
      disabled: ["invalid", "invalid"],
      otherCenter: ["invalid", "invalid"],
      unknown: ["invalid", "invalid"],
      malformed: ["invalid", "invalid"],
      teacherUnchanged: true,
      ofBInB: "valid",
    });
  });

  it("refuses other actors (42501) and a password that is not an argon2id PHC string (22023)", async () => {
    const out = await scenario(async (tx, as) => {
      const m = await queuedReset(tx, as);
      const h = tokenHash();
      await mint(tx, m, h);
      const codes: Record<string, string | null> = {};
      for (const [name, c] of [
        ["system", system()],
        ["teacher", staff("teacher")],
      ] as const) {
        await as(c);
        codes[`${name}Check`] = await attempt(tx, (sp) => check(sp, h));
        codes[`${name}Redeem`] = await attempt(tx, (sp) => redeem(sp, h));
        codes[`${name}Cleanup`] = await attempt(tx, (sp) => sp.execute(sql`select * from app_password_reset_cleanup()`));
      }
      await as(anonymous());
      codes.plain = await attempt(tx, (sp) => redeem(sp, h, "mat-khau-moi-rat-dai"));
      codes.bcrypt = await attempt(tx, (sp) => redeem(sp, h, "$2b$10$abcdefghijklmnopqrstuuXYZ"));
      codes.stillValid = await check(tx, h);
      return codes;
    });
    expect(out).toEqual({
      systemCheck: "42501",
      systemRedeem: "42501",
      systemCleanup: "42501",
      teacherCheck: "42501",
      teacherRedeem: "42501",
      teacherCleanup: "42501",
      plain: "22023",
      bcrypt: "22023",
      stillValid: "valid",
    });
  });
});

describe("guard and cleanup", () => {
  it("a link only ends, once: no other column changes and an ended link cannot change again", async () => {
    const out = await ownerScenario(async (tx) => {
      await ownerContext(tx, A.id, "system");
      const [m] = await tx.unsafe(
        `insert into staff_message (tenant_id, message_type, user_id) values ($1, 'password_reset', $2) returning id`,
        [A.id, userOf("teacher").id],
      );
      const h = tokenHash();
      await tx.unsafe(`select app_password_reset_mint($1, $2)`, [m.id, h]);
      const err = (q: string) =>
        tx
          .savepoint((sp) => sp.unsafe(q, [h]))
          .then(() => null)
          .catch((e: { code?: string }) => e.code ?? "error");
      return {
        rehash: await err(`update password_reset_token set token_hash = repeat('a', 64) where token_hash = $1`),
        extend: await err(`update password_reset_token set expires_at = expires_at + interval '1 minute' where token_hash = $1`),
        end: await err(`update password_reset_token set ended_at = now(), end_reason = 'replaced' where token_hash = $1`),
        again: await err(`update password_reset_token set ended_at = now(), end_reason = 'used', used_at = now() where token_hash = $1`),
      };
    });
    expect(out).toEqual({ rehash: "23514", extend: "23514", end: null, again: "23514" });
  });

  it("deletes request rows and ended or expired links older than 30 days, in this center only", async () => {
    const out = await ownerScenario(async (tx) => {
      await ownerContext(tx, A.id, "system");
      const ins = async (t: SeedTenant, h: string, role: StaffRole = "teacher") => {
        await ownerContext(tx, t.id, "system");
        const [m] = await tx.unsafe(
          `insert into staff_message (tenant_id, message_type, user_id) values ($1, 'password_reset', $2) returning id`,
          [t.id, userOf(role, t).id],
        );
        await tx.unsafe(`select app_password_reset_mint($1, $2)`, [m.id, h]);
      };
      const [oldA, newA, oldB] = [tokenHash(), tokenHash(), tokenHash()];
      await ins(A, oldA);
      await ins(B, oldB);
      for (const t of ["password_reset_token", "password_reset_request"]) {
        await tx.unsafe(`alter table ${t} no force row level security`);
      }
      await tx.unsafe(`alter table password_reset_token disable trigger password_reset_token_guard`);
      await tx.unsafe(
        `update password_reset_token set created_at = now() - interval '32 days', expires_at = now() - interval '31 days'
          where token_hash in ($1, $2)`,
        [oldA, oldB],
      );
      await tx.unsafe(`alter table password_reset_token enable trigger password_reset_token_guard`);
      await tx.unsafe(
        `insert into password_reset_request (tenant_id, email_hmac, created_at) values
           ($1, $3, now() - interval '31 days'), ($1, $3, now() - interval '1 day'), ($2, $3, now() - interval '31 days')`,
        [A.id, B.id, hmac("cleanup")],
      );
      for (const t of ["password_reset_token", "password_reset_request"]) {
        await tx.unsafe(`alter table ${t} force row level security`);
      }
      await ins(A, newA, "owner");
      await ownerContext(tx, A.id, "anonymous");
      const [r] = await tx.unsafe(`select * from app_password_reset_cleanup()`);
      const ours = [oldA, newA, oldB];
      const left = (await tx.unsafe(`select token_hash from password_reset_token where token_hash = any($1)`, [ours])).map(
        (x) => x.token_hash,
      );
      const [{ n }] = await tx.unsafe(`select count(*)::int as n from password_reset_request where email_hmac = $1`, [
        hmac("cleanup"),
      ]);
      await ownerContext(tx, B.id, "anonymous");
      const leftB = (await tx.unsafe(`select token_hash from password_reset_token where token_hash = any($1)`, [ours])).map(
        (x) => x.token_hash,
      );
      return { requests: r.requests, tokens: r.tokens, left, requestsLeft: n, leftB, newA, oldB };
    });
    expect(out).toMatchObject({ requests: 1, tokens: 1, left: [out.newA], requestsLeft: 1, leftB: [out.oldB] });
  });
});

describe("rollback of 0114", () => {
  it("refuses while password reset audit entries exist; ROLLBACK_0114 drops both tables and REAPPLY_0114 restores them; 0113's and 0112's chains go through it", async () => {
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: Record<string, unknown> = {};
    class Done extends Error {}
    try {
      await owner.begin(async (tx) => {
        await tx.unsafe(
          `select set_config('app.tenant_id', '${A.id}', true), set_config('app.actor_type', 'anonymous', true)`,
        );
        await tx.unsafe(
          `insert into audit_log (tenant_id, actor_type, action, entity_type) values ('${A.id}', 'anonymous', 'auth.password_reset_requested', 'app_user')`,
        );
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0114))
          .then(() => "ran")
          .catch((e: Error) => (/before rolling back 0114/.test(e.message) ? "refused" : e.message));
        const has = async () =>
          (await tx.unsafe(`select to_regclass('public.password_reset_token') is not null
                                   and to_regclass('public.password_reset_request') is not null as t`))[0].t as boolean;
        const policy = async () =>
          (await tx.unsafe(`select pg_get_expr(polwithcheck, polrelid) as e from pg_policy where polname = 'staff_message_insert'`))[0]
            .e as string;
        // 0115 (#106) and 0116 (#173) are newer: off first (ROLLBACK_0115 runs ROLLBACK_0116 first), back on after UP_0114 (as ROLLBACK_0114 / REAPPLY_0114 do).
        await tx.unsafe(ROLLBACK_0115);
        await tx.unsafe(CLEAR_0114);
        await tx.unsafe(DOWN_0114);
        const down = await has();
        const policyDown = await policy();
        await tx.unsafe(UP_0114);
        await tx.unsafe(REAPPLY_0115);
        const up = await has();
        await tx.unsafe(ROLLBACK_0114);
        const at0113 = await has();
        await tx.unsafe(REAPPLY_0114);
        await tx.unsafe(ROLLBACK_0113);
        const at0112 = await has();
        await tx.unsafe(REAPPLY_0113);
        const after0113 = await has();
        await tx.unsafe(ROLLBACK_0112);
        const at0110 = await has();
        await tx.unsafe(REAPPLY_0112);
        out = { refused, down, anonymousClauseDown: policyDown.includes("anonymous"), up, at0113, at0112, after0113, at0110, last: await has() };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await owner.end({ timeout: 5 });
    }
    expect(out).toEqual({
      refused: "refused",
      down: false,
      anonymousClauseDown: false,
      up: true,
      at0113: false,
      at0112: false,
      after0113: true,
      at0110: false,
      last: true,
    });
    // 0115 (#106) sits after 0114: ROLLBACK_0114 rolls it back first.
    expect(ROLLBACK_0114.startsWith(`${ROLLBACK_0115}\n`)).toBe(true);
    expect(REAPPLY_0114.endsWith(`\n${REAPPLY_0115}`)).toBe(true);
    // 0114 sits after 0113 (#105): ROLLBACK_0113 rolls it back first, and 0112's chain goes through 0113's.
    expect(ROLLBACK_0113.startsWith(`${ROLLBACK_0114}\n`)).toBe(true);
    expect(REAPPLY_0113.endsWith(`\n${REAPPLY_0114}`)).toBe(true);
    expect(ROLLBACK_0112.startsWith(`${ROLLBACK_0113}\n`)).toBe(true);
    expect(REAPPLY_0112.endsWith(`\n${REAPPLY_0113}`)).toBe(true);
  });
});
