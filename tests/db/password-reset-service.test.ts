// Staff password reset by email, application side (issue #179, ADR 0004 §9) against a real
// database as the APP role: request (throttle, delivery job, audit), the worker's minter, the
// reset page's check and the redeem (sessions ended, credential set, audit). The SQL functions are
// tested on their own in password-reset.test.ts. Each test makes its own fake login (own email)
// in the first seed center and removes it; committed data, so the app's own transactions run.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { withSystemActor, withTenant } from "@/db/tenant";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { mintPasswordResetLink } from "@/lib/auth/password-reset/minter";
import { checkPasswordResetToken, redeemPasswordReset, requestPasswordReset } from "@/lib/auth/password-reset/service";
import { createSession, validateSessionToken } from "@/lib/auth/session";
import { deleteExpiredSessionsAndAttempts, signInWithPassword } from "@/lib/auth/sign-in";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const ownerCtx = (t: T): RequestContext => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});

const HMAC_KEY = "db-test-only-email-hmac-key-0123456789";
const LIMITS = { maxPerEmail: 5, maxPerIp: 5, windowMinutes: 60 };
const OLD_PASSWORD = "AMatKhauCu#2026-x";
const NEW_PASSWORD = "MatKhauMoi#2026-y";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

const rows = async <R,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as R[];
const hex4 = () => (1 + randomInt(0xffff)).toString(16);
const freshIp = () => `2001:db8:${hex4()}:${hex4()}::${hex4()}`;

function recordingJobs() {
  const sent: { tenantId: string; staffMessageId: string }[] = [];
  const jobs: StaffJobSender = {
    async sendStaffDeliver(_tx, payload) {
      sent.push({ tenantId: payload.tenantId, staffMessageId: payload.staffMessageId });
    },
  };
  return { jobs, sent };
}

type Login = { id: string; email: string };
const made: { t: T; id: string }[] = [];

async function makeLogin(t: T, status: "active" | "invited" | "disabled" = "active"): Promise<Login> {
  const email = `dat-lai-${randomUUID()}@mau-a.example`;
  const id = await withTenant(
    ownerCtx(t),
    async (tx) => {
      const [u] = await rows<{ id: string }>(
        tx,
        sql`insert into app_user (tenant_id, email, full_name, role, status) values (${t.id}, ${email}, 'Người Dùng Mẫu', 'teacher', ${status}) returning id`,
      );
      return u.id;
    },
    app.db,
  );
  made.push({ t, id });
  if (status !== "invited") {
    const hash = await hashPassword(OLD_PASSWORD);
    await withTenant(
      anonymousContext(t.id),
      (tx) => tx.execute(sql`insert into user_credential (tenant_id, user_id, password_hash) values (${t.id}, ${id}, ${hash})`),
      app.db,
    );
  }
  return { id, email };
}

afterAll(async () => {
  const pool = createDb(process.env.DATABASE_URL!, { max: 1 });
  try {
    for (const { t, id } of made) {
      await withTenant(ownerCtx(t), (tx) => tx.execute(sql`delete from app_user where tenant_id = ${t.id} and id = ${id}`), pool.db);
    }
  } finally {
    await pool.close();
  }
  // This file commits its audit entries (the app's own transactions run). The rollback tests of
  // older migrations restore an audit action list that does not know them (tests/db/rollback-0114.ts
  // clears them only inside its own chain), so remove them: owner role, FORCE RLS lifted for the
  // delete in one transaction, as the rollback scripts do.
  const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    await owner.begin(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(`DELETE FROM audit_log WHERE action IN ('auth.password_reset_requested', 'auth.password_reset')`);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
    });
  } finally {
    await owner.end({ timeout: 5 });
  }
});

const messagesOf = (t: T, userId: string) =>
  withSystemActor(
    t.id,
    (tx) => rows<{ id: string; status: string; message_type: string }>(tx, sql`select id, status, message_type from staff_message where user_id = ${userId}`),
    app.db,
  );

const auditOf = (t: T, ip: string) =>
  withTenant(
    ownerCtx(t),
    (tx) =>
      rows<{ action: string; actor_type: string; actor_user_id: string | null; entity_id: string | null; data: Record<string, unknown> | null }>(
        tx,
        sql`select action, actor_type, actor_user_id, entity_id, data from audit_log where ip_address = ${ip} order by id`,
      ),
    app.db,
  );

const ask = (t: T, email: string, jobs: StaffJobSender, ip = freshIp()) =>
  requestPasswordReset({ tenantId: t.id, email, request: { ip, userAgent: "vitest" } }, { db: app.db, limits: LIMITS, hmacKey: HMAC_KEY, jobs });

/** What the worker does: mints the link of a queued message in a system transaction. */
const mintFor = (t: T, staffMessageId: string) =>
  withSystemActor(t.id, (tx) => mintPasswordResetLink(staffMessageId, tx, { rootDomain: "example.test" }), app.db);
const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);

describe("requestPasswordReset", () => {
  it("queues the email and its delivery job for an active login, and audits the request", async () => {
    const user = await makeLogin(A);
    const { jobs, sent } = recordingJobs();
    const ip = freshIp();
    // The address is matched trimmed and case-insensitively.
    const r = await ask(A, `  ${user.email.toUpperCase()} `, jobs, ip);
    expect(r.outcome).toBe("queued");
    const msgs = await messagesOf(A, user.id);
    expect(msgs).toEqual([{ id: expect.any(String), status: "queued", message_type: "password_reset" }]);
    expect(sent).toEqual([{ tenantId: A.id, staffMessageId: msgs[0].id }]);
    const audit = await auditOf(A, ip);
    expect(audit).toEqual([
      { action: "auth.password_reset_requested", actor_type: "anonymous", actor_user_id: null, entity_id: user.id, data: { outcome: "queued" } },
    ]);
    expect(JSON.stringify(audit)).not.toContain("mau-a.example");
  });

  it("an unknown email, an invited or a disabled login: no email, no job, same shape of answer", async () => {
    const invited = await makeLogin(A, "invited");
    const disabled = await makeLogin(A, "disabled");
    const { jobs, sent } = recordingJobs();
    const unknown = await ask(A, `nobody-${randomUUID()}@mau-a.example`, jobs);
    expect(unknown.outcome).toBe("unknown_account");
    expect((await ask(A, invited.email, jobs)).outcome).toBe("not_active");
    expect((await ask(A, disabled.email, jobs)).outcome).toBe("not_active");
    expect(sent).toEqual([]);
    expect(await messagesOf(A, invited.id)).toEqual([]);
    expect(await messagesOf(A, disabled.id)).toEqual([]);
  });

  it("another center's login is unknown here", async () => {
    const user = await makeLogin(B);
    const { jobs, sent } = recordingJobs();
    expect((await ask(A, user.email, jobs)).outcome).toBe("unknown_account");
    expect(sent).toEqual([]);
  });

  it("empty and over-long input is answered like an unknown email and audited", async () => {
    const { jobs, sent } = recordingJobs();
    const ip = freshIp();
    expect((await ask(A, "   ", jobs, ip)).outcome).toBe("unknown_account");
    expect((await ask(A, `${"a".repeat(300)}@mau-a.example`, jobs, ip)).outcome).toBe("unknown_account");
    expect(sent).toEqual([]);
    expect((await auditOf(A, ip)).map((e) => e.data)).toEqual([{ outcome: "unknown_account" }, { outcome: "unknown_account" }]);
  });

  it("throttles the sixth request for one email within the window (AC3): no email, audited as throttled", async () => {
    const user = await makeLogin(A);
    const { jobs, sent } = recordingJobs();
    const outcomes: string[] = [];
    for (let i = 0; i < 6; i++) outcomes.push((await ask(A, user.email, jobs)).outcome);
    expect(outcomes).toEqual(["queued", "queued", "queued", "queued", "queued", "throttled"]);
    expect(sent).toHaveLength(5);
    expect(await messagesOf(A, user.id)).toHaveLength(5);
  });

  it("throttles per IP bucket across different emails", async () => {
    const { jobs } = recordingJobs();
    const ip = freshIp();
    const outcomes: string[] = [];
    for (let i = 0; i < 6; i++) outcomes.push((await ask(A, `nobody-${randomUUID()}@mau-a.example`, jobs, ip)).outcome);
    expect(outcomes.slice(0, 5)).toEqual(Array(5).fill("unknown_account"));
    expect(outcomes[5]).toBe("throttled");
  });
});

describe("the link: mint, check, redeem", () => {
  async function linkFor(user: Login) {
    const { jobs } = recordingJobs();
    await ask(A, user.email, jobs);
    const [m] = await messagesOf(A, user.id);
    const minted = await mintFor(A, m.id);
    return { token: tokenOf(minted.link), minted };
  }
  const check = (token: string, t: T = A) => checkPasswordResetToken({ tenantId: t.id, token }, { db: app.db });
  const redeem = (token: string, password = NEW_PASSWORD, t: T = A, ip = freshIp()) =>
    redeemPasswordReset({ tenantId: t.id, token, password, request: { ip, userAgent: "vitest" } }, { db: app.db });
  const signIn = (email: string, password: string) =>
    signInWithPassword(
      { tenantId: A.id, email, password, request: { ip: freshIp(), userAgent: "vitest" } },
      { db: app.db, hmacKey: HMAC_KEY, limits: { maxFailuresPerIp: 5, maxFailuresPerEmail: 5, windowMs: 15 * 60 * 1000 } },
    );

  it("the minter returns the center's link and the 60 minute validity", async () => {
    const user = await makeLogin(A);
    const { minted, token } = await linkFor(user);
    expect(minted.link).toMatch(/^https:\/\/mau-a\.example\.test\/login\/reset\/[A-Za-z0-9_-]{43}$/);
    expect(minted.validity).toBe("60 phút");
    expect(await check(token)).toBe("valid");
    // Checking is read-only: still valid.
    expect(await check(token)).toBe("valid");
  });

  it("sets the password, ends every session and the link, audits it, and signs nobody in (AC2)", async () => {
    const user = await makeLogin(A);
    const { token } = await linkFor(user);
    const s1 = await withTenant(anonymousContext(A.id), (tx) => createSession(tx, { tenantId: A.id, userId: user.id }), app.db);
    const s2 = await withTenant(anonymousContext(A.id), (tx) => createSession(tx, { tenantId: A.id, userId: user.id }), app.db);
    const ip = freshIp();
    const done = await redeem(token, NEW_PASSWORD, A, ip);
    expect(done).toEqual({ outcome: "reset", devicesSignedOut: 2 });
    for (const s of [s1, s2]) {
      expect(await withTenant(anonymousContext(A.id), (tx) => validateSessionToken(tx, A.id, s.token), app.db)).toBeNull();
    }
    expect((await signIn(user.email, OLD_PASSWORD)).ok).toBe(false);
    expect((await signIn(user.email, NEW_PASSWORD)).ok).toBe(true);
    const audit = await auditOf(A, ip);
    expect(audit).toEqual([
      { action: "auth.password_reset", actor_type: "user", actor_user_id: user.id, entity_id: user.id, data: { devicesSignedOut: 2 } },
    ]);
    // The credential is readable by the sign-in's anonymous actor only.
    const [cred] = await withTenant(
      anonymousContext(A.id),
      (tx) => rows<{ password_hash: string; password_changed_at: Date | null }>(tx, sql`select password_hash, password_changed_at from user_credential where user_id = ${user.id}`),
      app.db,
    );
    expect(cred.password_changed_at).not.toBeNull();
    expect((await verifyPassword(cred.password_hash, NEW_PASSWORD)).ok).toBe(true);
  });

  it("is single use: a second try, and the page, say it was used (AC1)", async () => {
    const user = await makeLogin(A);
    const { token } = await linkFor(user);
    expect((await redeem(token)).outcome).toBe("reset");
    expect(await check(token)).toBe("used");
    const ip = freshIp();
    expect(await redeem(token, "KhacHoanToan#2026", A, ip)).toEqual({ outcome: "used" });
    expect(await auditOf(A, ip)).toEqual([]);
    expect((await signIn(user.email, NEW_PASSWORD)).ok).toBe(true);
    expect((await signIn(user.email, "KhacHoanToan#2026")).ok).toBe(false);
  });

  it("a newer link replaces the older one: the older says expired", async () => {
    const user = await makeLogin(A);
    const first = await linkFor(user);
    const second = await linkFor(user);
    expect(await check(first.token)).toBe("expired");
    expect(await check(second.token)).toBe("valid");
    expect((await redeem(first.token)).outcome).toBe("expired");
    expect((await redeem(second.token)).outcome).toBe("reset");
  });

  it("a password outside 10..128 characters is refused before anything is written; the link stays valid", async () => {
    const user = await makeLogin(A);
    const { token } = await linkFor(user);
    expect(await redeem(token, "ngan")).toEqual({ outcome: "too_short" });
    expect(await redeem(token, "x".repeat(129))).toEqual({ outcome: "too_long" });
    // Code points, not UTF-16 units: 128 emoji fit, 129 do not (checked before hashing).
    expect(await redeem(token, "\u{1F600}".repeat(129))).toEqual({ outcome: "too_long" });
    expect(await check(token)).toBe("valid");
    expect((await signIn(user.email, OLD_PASSWORD)).ok).toBe(true);
  });

  it("a token of the wrong shape, an unknown one, or another center's is invalid", async () => {
    const user = await makeLogin(A);
    const { token } = await linkFor(user);
    expect(await check("short")).toBe("invalid");
    expect(await check("A".repeat(43))).toBe("invalid");
    expect(await check(token, B)).toBe("invalid");
    expect(await redeem(token, NEW_PASSWORD, B)).toEqual({ outcome: "invalid" });
    expect(await redeem("short")).toEqual({ outcome: "invalid" });
    expect(await check(token)).toBe("valid");
  });

  it("a login disabled after the request cannot use the link", async () => {
    const user = await makeLogin(A);
    const { token } = await linkFor(user);
    await withTenant(ownerCtx(A), (tx) => tx.execute(sql`update app_user set status = 'disabled' where id = ${user.id}`), app.db);
    expect(await check(token)).toBe("invalid");
    expect((await redeem(token)).outcome).toBe("invalid");
  });
});

describe("housekeeping", () => {
  it("deleteExpiredSessionsAndAttempts also runs the password reset cleanup", async () => {
    const result = await deleteExpiredSessionsAndAttempts(A.id, { db: app.db });
    expect(result.resetRequests).toBeGreaterThanOrEqual(0);
    expect(result.resetLinks).toBeGreaterThanOrEqual(0);
  });
});
