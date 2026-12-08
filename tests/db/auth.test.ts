// Staff sign-in and sessions (issue #5, 0004-auth) against a real database, as the APP role:
// session lifecycle, rate limits, same email in two centers, cross-center sessions, disabled
// users, audit entries and cleanup.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { appUser, authSession as session, loginAttempt, userCredential } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { SESSION_ABSOLUTE_MS, SESSION_IDLE_MS } from "@/lib/auth/config";
import { emailHmac } from "@/lib/auth/email";
import { hashPassword } from "@/lib/auth/password";
import {
  deleteSessionByToken,
  deleteUserSessions,
  validateSessionToken,
} from "@/lib/auth/session";
import { deleteExpiredSessionsAndAttempts, signInWithPassword, type SignInOptions } from "@/lib/auth/sign-in";
import { hashSessionToken } from "@/lib/auth/token";
import { SEED_PASSWORD, SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const userOf = (t: T, role: string) => t.users.find((u) => u.role === role)!;
const ownerCtx = (t: T): RequestContext => ({
  tenantId: t.id,
  userId: userOf(t, "owner").id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const HMAC_KEY = "db-test-only-email-hmac-key-0123456789";
const LIMITS = { maxFailuresPerIp: 5, maxFailuresPerEmail: 5, windowMs: 15 * 60 * 1000 };

let app: { db: Db; close: () => Promise<void> };
let opts: SignInOptions;

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  opts = { db: app.db, limits: LIMITS, hmacKey: HMAC_KEY };
});
afterAll(async () => {
  await app?.close();
});

async function rows<R>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<R[]> {
  return (await db.execute(query)) as unknown as R[];
}

/** A fresh IPv6 documentation address in its own /64, so tests never share a rate-limit bucket. */
/** A non-zero 16-bit group without leading zeros (as Postgres prints it). */
const hex4 = () => (1 + randomInt(0xffff)).toString(16);
const freshIp = () => `2001:db8:${hex4()}:${hex4()}::${hex4()}`;
const marker = () => `t-${randomUUID()}`;

function signIn(
  t: T,
  email: string,
  password: string,
  input: { ip?: string | null; requestId?: string; now?: Date } = {},
) {
  return signInWithPassword(
    {
      tenantId: t.id,
      email,
      password,
      request: { ip: input.ip === undefined ? freshIp() : input.ip, userAgent: "vitest", requestId: input.requestId },
    },
    { ...opts, now: input.now },
  );
}

const validate = (t: T, token: string, now?: Date, hostTenant: T = t) =>
  withTenant(anonymousContext(t.id), (tx) => validateSessionToken(tx, hostTenant.id, token, now), app.db);

const sessionRow = (t: T, token: string) =>
  withTenant(
    ownerCtx(t),
    (tx) =>
      tx
        .select({
          lastSeenAt: session.lastSeenAt,
          idleExpiresAt: session.idleExpiresAt,
          expiresAt: session.expiresAt,
          ip: session.ip,
          userAgent: session.userAgent,
        })
        .from(session)
        .where(eq(session.tokenHash, hashSessionToken(token))),
    app.db,
  ).then((r) => r[0]);

const auditFor = (t: T, requestId: string) =>
  withTenant(
    ownerCtx(t),
    (tx) =>
      rows<{ action: string; actor_type: string; actor_user_id: string | null; data: unknown; ip_address: string | null }>(
        tx,
        sql`select action, actor_type, actor_user_id, data, ip_address from audit_log where request_id = ${requestId}`,
      ),
    app.db,
  );

const attemptsFor = (t: T, email: string) =>
  withTenant(
    anonymousContext(t.id),
    (tx) =>
      rows<{ success: boolean; reason: string | null }>(
        tx,
        sql`select success, reason from login_attempt where email_hmac = ${emailHmac(email, HMAC_KEY)} order by id`,
      ),
    app.db,
  );

/** A throwaway staff user (deleted after the test) with its own email and password. */
async function withTestUser<R>(
  t: T,
  input: { email?: string; password?: string; role?: "teacher" | "sales" },
  fn: (u: { id: string; email: string; password: string }) => Promise<R>,
): Promise<R> {
  const id = randomUUID();
  const email = input.email ?? `kiem-thu-${id.slice(0, 8)}@${t.subdomain}.example`;
  const password = input.password ?? `MatKhau-${randomBytes(6).toString("hex")}`;
  const passwordHash = await hashPassword(password);
  await withTenant(
    ownerCtx(t),
    (tx) =>
      tx.insert(appUser).values({
        id,
        tenantId: t.id,
        email,
        fullName: "Người dùng kiểm thử (Mẫu)",
        role: input.role ?? "teacher",
      }),
    app.db,
  );
  // ADR 0008: only the pre-sign-in context (or the user) may write a credential row.
  await withTenant(
    anonymousContext(t.id),
    (tx) => tx.insert(userCredential).values({ tenantId: t.id, userId: id, passwordHash }),
    app.db,
  );
  try {
    return await fn({ id, email, password });
  } finally {
    await withTenant(ownerCtx(t), (tx) => tx.execute(sql`delete from app_user where id = ${id}`), app.db);
  }
}

describe("signInWithPassword", () => {
  it("signs a seeded owner in: session row (hash only), attempt, audit entry, owner sees every branch", async () => {
    const requestId = marker();
    const ip = freshIp();
    const r = await signIn(A, userOf(A, "owner").email, SEED_PASSWORD, { ip, requestId });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.userId).toBe(userOf(A, "owner").id);

    const stored = await sessionRow(A, r.token);
    expect(stored).toBeDefined();
    expect(stored.ip).toBe(ip);
    expect(stored.userAgent).toBe("vitest");
    expect(stored.expiresAt.getTime() - stored.lastSeenAt.getTime()).toBe(SESSION_ABSOLUTE_MS);
    expect(stored.idleExpiresAt.getTime() - stored.lastSeenAt.getTime()).toBe(SESSION_IDLE_MS);

    const s = await validate(A, r.token);
    expect(s).toMatchObject({ tenantId: A.id, userId: userOf(A, "owner").id, role: "owner" });
    expect(s!.branchIds.sort()).toEqual(A.branches.map((b) => b.id).sort());
    expect(s!.ctx).toEqual({
      actorType: "user",
      tenantId: A.id,
      userId: s!.userId,
      role: "owner",
      branchIds: s!.branchIds,
    });
    expect(s).not.toHaveProperty("token");

    expect(await auditFor(A, requestId)).toEqual([
      { action: "auth.sign_in", actor_type: "user", actor_user_id: userOf(A, "owner").id, data: { method: "password" }, ip_address: ip },
    ]);
    expect((await attemptsFor(A, userOf(A, "owner").email)).at(-1)).toEqual({ success: true, reason: null });
  });

  it("gives non-owners only their user_branch branches", async () => {
    const r = await signIn(A, userOf(A, "branch_manager").email, SEED_PASSWORD);
    expect(r.ok).toBe(true);
    const s = await validate(A, (r as { token: string }).token);
    expect(s).toMatchObject({ role: "branch_manager", branchIds: [A.branches[0].id] });
  });

  it("accepts the email in any case with surrounding spaces", async () => {
    const r = await signIn(A, `  ${userOf(A, "hr").email.toUpperCase()} `, SEED_PASSWORD);
    expect(r.ok).toBe(true);
  });

  it("refuses a wrong password and an unknown email with the same answer, audited with reasons", async () => {
    const wrongId = marker();
    const unknownId = marker();
    const wrong = await signIn(A, userOf(A, "accountant").email, "sai-mat-khau-123", { requestId: wrongId });
    const unknownEmail = `khong-co-${randomUUID()}@mau-a.example`;
    const unknown = await signIn(A, unknownEmail, "sai-mat-khau-123", { requestId: unknownId });
    expect(wrong).toEqual({ ok: false, error: "invalid" });
    expect(unknown).toEqual(wrong);

    expect(await auditFor(A, wrongId)).toEqual([
      expect.objectContaining({
        action: "auth.sign_in_failed",
        actor_type: "user",
        actor_user_id: userOf(A, "accountant").id,
        data: { reason: "wrong_password", method: "password" },
      }),
    ]);
    expect(await auditFor(A, unknownId)).toEqual([
      expect.objectContaining({
        action: "auth.sign_in_failed",
        actor_type: "anonymous",
        actor_user_id: null,
        data: { reason: "unknown_account", method: "password" },
      }),
    ]);
    expect(await attemptsFor(A, unknownEmail)).toEqual([{ success: false, reason: "unknown_account" }]);
  });

  it("never stores the password or the email in the audit log or login_attempt", async () => {
    const requestId = marker();
    const email = `bi-mat-${randomUUID()}@mau-a.example`;
    await signIn(A, email, "MatKhauBiMat-987", { requestId });
    // audit_log is read as the owner; login_attempt only by the anonymous actor (drizzle/0008).
    const audits = await withTenant(
      ownerCtx(A),
      (tx) =>
        rows<{ t: string }>(
          tx,
          sql`select coalesce(string_agg(row_to_json(a)::text, ''), '') as t from audit_log a where request_id = ${requestId}`,
        ),
      app.db,
    );
    const attempts = await withTenant(
      anonymousContext(A.id),
      (tx) =>
        rows<{ t: string }>(tx, sql`select coalesce(string_agg(row_to_json(l)::text, ''), '') as t from login_attempt l`),
      app.db,
    );
    const dump = [{ t: audits[0].t + attempts[0].t }];
    expect(dump[0].t).not.toContain("MatKhauBiMat");
    expect(dump[0].t).not.toContain(email);
  });

  it("re-hashes a password stored with outdated settings, keeping password_changed_at", async () => {
    const { hash } = await import("@node-rs/argon2");
    await withTestUser(A, {}, async (u) => {
      const old = await hash(u.password, { memoryCost: 4096, timeCost: 3, parallelism: 1 });
      const changedAt = new Date("2026-01-01T00:00:00Z");
      await withTenant(
        anonymousContext(A.id),
        (tx) =>
          tx
            .update(userCredential)
            .set({ passwordHash: old, passwordChangedAt: changedAt })
            .where(eq(userCredential.userId, u.id)),
        app.db,
      );
      expect((await signIn(A, u.email, u.password)).ok).toBe(true);
      const [row] = await withTenant(
        anonymousContext(A.id),
        (tx) =>
          tx
            .select({
              passwordHash: userCredential.passwordHash,
              passwordChangedAt: userCredential.passwordChangedAt,
              lastLoginAt: appUser.lastLoginAt,
            })
            .from(appUser)
            .innerJoin(userCredential, eq(userCredential.userId, appUser.id))
            .where(eq(appUser.id, u.id)),
        app.db,
      );
      expect(row.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(row.passwordChangedAt!.getTime()).toBe(changedAt.getTime());
      expect(row.lastLoginAt).not.toBeNull();
      expect((await signIn(A, u.email, u.password)).ok).toBe(true);
    });
  });
});

describe("same email in two centers", () => {
  it("has its own password and its own sessions in each center", async () => {
    const email = `chung-${randomUUID().slice(0, 8)}@example.com`;
    await withTestUser(A, { email, password: "MatKhau-TrungTam-A" }, (ua) =>
      withTestUser(B, { email, password: "MatKhau-TrungTam-B" }, async (ub) => {
        expect(await signIn(A, email, "MatKhau-TrungTam-B")).toEqual({ ok: false, error: "invalid" });
        expect(await signIn(B, email, "MatKhau-TrungTam-A")).toEqual({ ok: false, error: "invalid" });
        const inA = await signIn(A, email, "MatKhau-TrungTam-A");
        const inB = await signIn(B, email, "MatKhau-TrungTam-B");
        expect(inA).toMatchObject({ ok: true, userId: ua.id });
        expect(inB).toMatchObject({ ok: true, userId: ub.id });
        const tokenA = (inA as { token: string }).token;
        const tokenB = (inB as { token: string }).token;
        expect((await validate(A, tokenA))?.userId).toBe(ua.id);
        expect((await validate(B, tokenB))?.userId).toBe(ub.id);
        expect(await validate(B, tokenA)).toBeNull();
        expect(await validate(A, tokenB)).toBeNull();
      }),
    );
  });
});

describe("sessions across centers", () => {
  it("rejects center A's session on center B (RLS and the explicit tenant check)", async () => {
    const r = await signIn(A, userOf(A, "sales").email, SEED_PASSWORD);
    const token = (r as { token: string }).token;
    // B's context: RLS hides A's row.
    expect(await validate(B, token)).toBeNull();
    // A's context but B's host: the explicit tenant check refuses it.
    expect(await validate(A, token, undefined, B)).toBeNull();
    // Still valid on A, and not deleted by the attempts above.
    expect((await validate(A, token))?.userId).toBe(userOf(A, "sales").id);
  });
});

describe("session lifecycle", () => {
  it("extends the idle window at most hourly, never past the absolute expiry, then expires", async () => {
    await withTestUser(A, {}, async (u) => {
      const t0 = new Date(Date.now() - 2 * DAY);
      const r = await signIn(A, u.email, u.password, { now: t0 });
      const token = (r as { token: string }).token;
      const at = (ms: number) => new Date(t0.getTime() + ms);

      // Within the first hour: valid, not extended.
      expect(await validate(A, token, at(30 * 60 * 1000))).not.toBeNull();
      expect((await sessionRow(A, token)).lastSeenAt.getTime()).toBe(t0.getTime());

      // After an hour: extended to now + 14 days.
      expect(await validate(A, token, at(2 * HOUR))).not.toBeNull();
      let row = await sessionRow(A, token);
      expect(row.lastSeenAt.getTime()).toBe(at(2 * HOUR).getTime());
      expect(row.idleExpiresAt.getTime()).toBe(at(2 * HOUR + SESSION_IDLE_MS).getTime());

      // Used every 13 days: stays valid, but the idle window is capped at the absolute expiry.
      expect(await validate(A, token, at(13 * DAY))).not.toBeNull();
      expect(await validate(A, token, at(26 * DAY))).not.toBeNull();
      row = await sessionRow(A, token);
      expect(row.idleExpiresAt.getTime()).toBe(row.expiresAt.getTime());
      expect(row.expiresAt.getTime()).toBe(at(SESSION_ABSOLUTE_MS).getTime());

      // At the absolute expiry: refused and deleted.
      expect(await validate(A, token, at(SESSION_ABSOLUTE_MS))).toBeNull();
      expect(await sessionRow(A, token)).toBeUndefined();
    });
  });

  it("expires after 14 idle days and deletes the row", async () => {
    await withTestUser(A, {}, async (u) => {
      const t0 = new Date();
      const token = ((await signIn(A, u.email, u.password, { now: t0 })) as { token: string }).token;
      expect(await validate(A, token, new Date(t0.getTime() + SESSION_IDLE_MS - 1000))).not.toBeNull();
      // That use pushed the window forward; 14 idle days after it, the session is gone.
      const row = await sessionRow(A, token);
      expect(await validate(A, token, new Date(row.idleExpiresAt.getTime()))).toBeNull();
      expect(await sessionRow(A, token)).toBeUndefined();
    });
  });

  it("sign-out deletes the row; the old token is refused afterwards", async () => {
    const token = ((await signIn(A, userOf(A, "teacher").email, SEED_PASSWORD)) as { token: string }).token;
    expect(await validate(A, token)).not.toBeNull();
    const userId = await withTenant(anonymousContext(A.id), (tx) => deleteSessionByToken(tx, token), app.db);
    expect(userId).toBe(userOf(A, "teacher").id);
    expect(await validate(A, token)).toBeNull();
    expect(await sessionRow(A, token)).toBeUndefined();
  });

  it("reads role changes on the next request", async () => {
    await withTestUser(A, { role: "teacher" }, async (u) => {
      const token = ((await signIn(A, u.email, u.password)) as { token: string }).token;
      expect((await validate(A, token))?.role).toBe("teacher");
      await withTenant(ownerCtx(A), (tx) => tx.execute(sql`update app_user set role = 'sales' where id = ${u.id}`), app.db);
      expect((await validate(A, token))?.role).toBe("sales");
    });
  });

  it("deleteUserSessions ends every session of a user", async () => {
    await withTestUser(A, {}, async (u) => {
      const t1 = ((await signIn(A, u.email, u.password)) as { token: string }).token;
      const t2 = ((await signIn(A, u.email, u.password)) as { token: string }).token;
      expect(await withTenant(ownerCtx(A), (tx) => deleteUserSessions(tx, u.id), app.db)).toBe(2);
      expect(await validate(A, t1)).toBeNull();
      expect(await validate(A, t2)).toBeNull();
    });
  });
});

describe("disabled users", () => {
  it("are refused: existing sessions deleted, new sign-ins fail with the generic answer", async () => {
    await withTestUser(A, {}, async (u) => {
      const t1 = ((await signIn(A, u.email, u.password)) as { token: string }).token;
      const t2 = ((await signIn(A, u.email, u.password)) as { token: string }).token;
      await withTenant(
        ownerCtx(A),
        (tx) => tx.execute(sql`update app_user set status = 'disabled' where id = ${u.id}`),
        app.db,
      );
      expect(await validate(A, t1)).toBeNull();
      // Every session of the user went, not just the one presented.
      expect(await sessionRow(A, t2)).toBeUndefined();

      const requestId = marker();
      expect(await signIn(A, u.email, u.password, { requestId })).toEqual({ ok: false, error: "invalid" });
      expect(await auditFor(A, requestId)).toEqual([
        expect.objectContaining({ actor_user_id: u.id, data: { reason: "account_disabled", method: "password" } }),
      ]);
    });
  });
});

describe("invited users (issue #54)", () => {
  it("are refused with the generic answer and recorded as account_not_active, not account_disabled", async () => {
    await withTestUser(A, {}, async (u) => {
      await withTenant(
        ownerCtx(A),
        (tx) => tx.execute(sql`update app_user set status = 'invited' where id = ${u.id}`),
        app.db,
      );
      const requestId = marker();
      expect(await signIn(A, u.email, u.password, { requestId })).toEqual({ ok: false, error: "invalid" });
      expect(await attemptsFor(A, u.email)).toEqual([{ success: false, reason: "account_not_active" }]);
      expect(await auditFor(A, requestId)).toEqual([
        expect.objectContaining({
          action: "auth.sign_in_failed",
          actor_user_id: u.id,
          data: { reason: "account_not_active", method: "password" },
        }),
      ]);
      // Same answer as a wrong password: the account state is not revealed.
      expect(await signIn(A, u.email, "sai-mat-khau")).toEqual({ ok: false, error: "invalid" });
      expect((await attemptsFor(A, u.email)).map((a) => a.reason)).toEqual(["account_not_active", "wrong_password"]);
    });
  });
});

describe("rate limiting", () => {
  it("after 5 failures from one IP refuses the next attempt, even with the right password", async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      expect(await signIn(B, `sai-${i}-${randomUUID()}@mau-b.example`, "sai-mat-khau", { ip })).toEqual({
        ok: false,
        error: "invalid",
      });
    }
    const requestId = marker();
    expect(await signIn(B, userOf(B, "owner").email, SEED_PASSWORD, { ip, requestId })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    expect(await auditFor(B, requestId)).toEqual([
      expect.objectContaining({
        action: "auth.sign_in_failed",
        actor_user_id: userOf(B, "owner").id,
        data: { reason: "rate_limited", method: "password" },
      }),
    ]);
    // Other IPs are not affected.
    expect((await signIn(B, userOf(B, "owner").email, SEED_PASSWORD)).ok).toBe(true);
  });

  it("after 5 failures for one email refuses it from any IP; other emails still work", async () => {
    await withTestUser(B, {}, async (u) => {
      for (let i = 0; i < 5; i++) {
        expect((await signIn(B, u.email, "sai-mat-khau")).ok).toBe(false);
      }
      expect(await signIn(B, u.email, u.password)).toEqual({ ok: false, error: "rate_limited" });
      expect(await signIn(B, u.email.toUpperCase(), u.password)).toEqual({ ok: false, error: "rate_limited" });
      expect((await signIn(B, userOf(B, "hr").email, SEED_PASSWORD)).ok).toBe(true);
      const attempts = await attemptsFor(B, u.email);
      expect(attempts.map((a) => a.reason)).toEqual([
        ...Array(5).fill("wrong_password"),
        "rate_limited",
        "rate_limited",
      ]);
    });
  });

  it("limits per email when the IP is unknown", async () => {
    await withTestUser(B, {}, async (u) => {
      for (let i = 0; i < 5; i++) await signIn(B, u.email, "sai-mat-khau", { ip: null });
      expect(await signIn(B, u.email, u.password, { ip: null })).toEqual({ ok: false, error: "rate_limited" });
    });
  });

  it("ends 15 minutes after the failures; refused attempts do not extend it", async () => {
    await withTestUser(B, {}, async (u) => {
      const t0 = new Date(Date.now() - 60 * 60 * 1000);
      const at = (min: number) => new Date(t0.getTime() + min * 60 * 1000);
      for (let i = 0; i < 5; i++) await signIn(B, u.email, "sai-mat-khau", { now: at(0) });
      expect(await signIn(B, u.email, u.password, { now: at(10) })).toEqual({ ok: false, error: "rate_limited" });
      expect(await signIn(B, u.email, u.password, { now: at(14) })).toEqual({ ok: false, error: "rate_limited" });
      expect((await signIn(B, u.email, u.password, { now: at(16) })).ok).toBe(true);
    });
  });

  it("counts failures per center: failures on B do not limit the same email on A", async () => {
    const email = `chung-gioi-han-${randomUUID().slice(0, 8)}@example.com`;
    await withTestUser(A, { email }, (ua) =>
      withTestUser(B, { email }, async () => {
        for (let i = 0; i < 5; i++) await signIn(B, email, "sai-mat-khau");
        expect((await signIn(B, email, "sai-mat-khau")).ok).toBe(false);
        expect(await signIn(A, email, ua.password)).toMatchObject({ ok: true });
      }),
    );
  });
});

describe("rate limiting under parallel requests", () => {
  const N = 12;
  let wide: { db: Db; close: () => Promise<void> };
  beforeAll(() => {
    // Enough connections that the requests really run at the same time.
    wide = createDb(process.env.DATABASE_URL!, { max: N });
  });
  afterAll(async () => {
    await wide?.close();
  });

  async function parallel(attempts: { t: T; email: string; password: string; ip: string | null }[]) {
    let checks = 0;
    const results = await Promise.all(
      attempts.map((a) =>
        signInWithPassword(
          { tenantId: a.t.id, email: a.email, password: a.password, request: { ip: a.ip, userAgent: "vitest" } },
          { ...opts, db: wide.db, onPasswordCheck: () => checks++ },
        ),
      ),
    );
    const errors = results.map((r) => (r.ok ? "ok" : r.error));
    return { checks, invalid: errors.filter((e) => e === "invalid").length, limited: errors.filter((e) => e === "rate_limited").length };
  }

  const attemptsFromBucket = (t: T, bucket: string) =>
    withTenant(
      anonymousContext(t.id),
      (tx) =>
        rows<{ reason: string | null }>(tx, sql`select reason from login_attempt where ip <<= ${bucket}::inet order by id`),
      app.db,
    );

  it(`${N} parallel attempts from one IP: at most ${LIMITS.maxFailuresPerIp} password checks, the rest refused`, async () => {
    const ip = freshIp();
    const r = await parallel(
      Array.from({ length: N }, (_, i) => ({ t: B, email: `song-song-${i}-${randomUUID()}@mau-b.example`, password: "sai-mat-khau", ip })),
    );
    expect(r.checks).toBe(LIMITS.maxFailuresPerIp);
    expect(r.invalid).toBe(LIMITS.maxFailuresPerIp);
    expect(r.limited).toBe(N - LIMITS.maxFailuresPerIp);
    const reasons = (await attemptsFromBucket(B, `${ip}/128`)).map((a) => a.reason).sort();
    expect(reasons).toEqual([
      ...Array(N - LIMITS.maxFailuresPerIp).fill("rate_limited"),
      ...Array(LIMITS.maxFailuresPerIp).fill("unknown_account"),
    ]);
  });

  it(`${N} parallel attempts for one email from many IPs: at most ${LIMITS.maxFailuresPerEmail} password checks`, async () => {
    await withTestUser(B, {}, async (u) => {
      const r = await parallel(Array.from({ length: N }, () => ({ t: B, email: u.email, password: "sai-mat-khau", ip: freshIp() })));
      expect(r.checks).toBe(LIMITS.maxFailuresPerEmail);
      expect(r.invalid).toBe(LIMITS.maxFailuresPerEmail);
      expect(r.limited).toBe(N - LIMITS.maxFailuresPerEmail);
      const reasons = (await attemptsFor(B, u.email)).map((a) => a.reason).sort();
      expect(reasons).toEqual([
        ...Array(N - LIMITS.maxFailuresPerEmail).fill("rate_limited"),
        ...Array(LIMITS.maxFailuresPerEmail).fill("wrong_password"),
      ]);
    });
  });

  it("parallel attempts with the right password all succeed and leave no provisional failures", async () => {
    await withTestUser(B, {}, async (u) => {
      const ip = freshIp();
      const r = await parallel(Array.from({ length: 4 }, () => ({ t: B, email: u.email, password: u.password, ip })));
      expect(r).toMatchObject({ checks: 4, invalid: 0, limited: 0 });
      expect(await attemptsFor(B, u.email)).toEqual(Array(4).fill({ success: true, reason: null }));
    });
  });
});

describe("rate limiting: IPv6 /64 and successes", () => {
  it("counts every address of an IPv6 /64 together", async () => {
    const site = hex4();
    const subnet = hex4();
    const prefix = `2001:db8:${site}:${subnet}`;
    for (let i = 0; i < 5; i++) {
      await signIn(B, `mang-${i}-${randomUUID()}@mau-b.example`, "sai-mat-khau", { ip: `${prefix}::${i + 1}` });
    }
    expect(await signIn(B, userOf(B, "owner").email, SEED_PASSWORD, { ip: `${prefix}:ffff:ffff:ffff:ffff` })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    // The neighbouring /64 is a different bucket.
    expect((await signIn(B, userOf(B, "owner").email, SEED_PASSWORD, { ip: `2001:db8:${site}:${(parseInt(subnet, 16) ^ 1).toString(16)}::1` })).ok).toBe(true);
  });

  it("a successful sign-in clears the email's earlier failures, not the IP's", async () => {
    await withTestUser(B, {}, async (u) => {
      for (let i = 0; i < 4; i++) await signIn(B, u.email, "sai-mat-khau");
      expect((await signIn(B, u.email, u.password)).ok).toBe(true);
      // Four more failures for the email: still allowed, because the success cleared the first four.
      for (let i = 0; i < 4; i++) await signIn(B, u.email, "sai-mat-khau");
      expect((await signIn(B, u.email, u.password)).ok).toBe(true);
    });
    await withTestUser(B, {}, async (u) => {
      const ip = freshIp();
      for (let i = 0; i < 4; i++) await signIn(B, `ip-${i}-${randomUUID()}@mau-b.example`, "sai-mat-khau", { ip });
      expect((await signIn(B, u.email, u.password, { ip })).ok).toBe(true);
      await signIn(B, `ip-x-${randomUUID()}@mau-b.example`, "sai-mat-khau", { ip });
      expect(await signIn(B, u.email, u.password, { ip })).toEqual({ ok: false, error: "rate_limited" });
    });
  });
});

describe("deleteExpiredSessionsAndAttempts", () => {
  it("deletes the center's expired sessions and attempts older than 30 days, nothing else", async () => {
    await withTestUser(A, {}, async (u) => {
      const live = ((await signIn(A, u.email, u.password)) as { token: string }).token;
      const old = ((await signIn(A, u.email, u.password, { now: new Date(Date.now() - 20 * DAY) })) as {
        token: string;
      }).token;
      const oldAttempt = await withTenant(
        anonymousContext(A.id),
        async (tx) => {
          const [r] = await tx
            .insert(loginAttempt)
            .values({
              tenantId: A.id,
              emailHmac: emailHmac(u.email, HMAC_KEY),
              ip: null,
              success: false,
              reason: "wrong_password",
              createdAt: new Date(Date.now() - 31 * DAY),
            })
            .returning({ id: loginAttempt.id });
          return r.id;
        },
        app.db,
      );
      // B's expired session must survive A's cleanup.
      const bUser = userOf(B, "teacher");
      const bToken = ((await signIn(B, bUser.email, SEED_PASSWORD, { now: new Date(Date.now() - 20 * DAY) })) as {
        token: string;
      }).token;

      const result = await deleteExpiredSessionsAndAttempts(A.id, { db: app.db });
      expect(result.sessions).toBeGreaterThanOrEqual(1);
      expect(result.attempts).toBeGreaterThanOrEqual(1);
      expect(await sessionRow(A, old)).toBeUndefined();
      expect(await sessionRow(A, live)).toBeDefined();
      const left = await withTenant(
        anonymousContext(A.id),
        (tx) => rows(tx, sql`select 1 from login_attempt where id = ${oldAttempt}`),
        app.db,
      );
      expect(left).toEqual([]);
      expect(await sessionRow(B, bToken)).toBeDefined();
      await deleteExpiredSessionsAndAttempts(B.id, { db: app.db });
      expect(await sessionRow(B, bToken)).toBeUndefined();
    });
  });
});
