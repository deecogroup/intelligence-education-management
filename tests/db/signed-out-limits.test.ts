// Per-IP limits across centers in the five signed-out services (issue #361 AC1, ADR 0017): with a
// low maximum, `max` requests are admitted and the next is refused with the endpoint's existing
// limited result, counting requests made at center A against requests at center B; a refused
// request writes none of the endpoint's own rows and is audited with allCenters; an unknown IP and
// `off` are never refused by this layer. The function itself is tested in signin-hardening.test.ts.
// Committed data (the services run their own transactions), keyed by random IPs and phones.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext } from "@/db/context";
import { withTenant } from "@/db/tenant";
import { generatePortalLinkToken } from "@/lib/auth/portal/link-contract";
import { redeemPortalLink } from "@/lib/auth/portal/link";
import { requestPortalCode, verifyPortalCode } from "@/lib/auth/portal/service";
import { requestPasswordReset } from "@/lib/auth/password-reset/service";
import { signInWithPassword } from "@/lib/auth/sign-in";
import type { SignedOutIpLimits } from "@/lib/auth/signed-out-limit";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const HMAC_KEY = "db-test-only-email-hmac-key-0123456789";
const OTP_KEY = "db-test-only-otp-hmac-key-0123456789abcdef";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

const hex4 = () => (1 + randomInt(0xffff)).toString(16);
const freshIp = () => `2001:db8:${hex4()}:${hex4()}::${hex4()}`;
const limits = (max: number, enabled = true): SignedOutIpLimits => {
  const l = { max, windowMinutes: 15 };
  return {
    enabled,
    endpoints: { staff_sign_in: l, portal_code_request: l, portal_code_check: l, portal_link: l, password_reset_request: l },
  };
};
const rows = async <R,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as R[];
const asAnon = <R,>(t: T, fn: (tx: Tx) => Promise<R>) => withTenant(anonymousContext(t.id), fn, app.db);
const req = (ip: string | null) => ({ ip, userAgent: "vitest" });
const phone = () => `09${String(randomInt(10_000_000, 99_999_999))}`;
const noJobs: StaffJobSender = { async sendStaffDeliver() {} };

/** Audit rows of an action from this IP in a center carrying allCenters (read as the center's owner). */
const auditMeta = (t: T, action: string, ip: string) =>
  withTenant(
    { tenantId: t.id, userId: t.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
    (tx) =>
      rows<{ data: Record<string, unknown> | null }>(
        tx,
        sql`select data from audit_log where action = ${action} and ip_address = ${ip} and data ->> 'allCenters' = 'true'`,
      ),
    app.db,
  );

describe("staff sign-in", () => {
  const signIn = (t: T, email: string, ip: string | null, l: SignedOutIpLimits) =>
    signInWithPassword(
      { tenantId: t.id, email, password: "sai-mat-khau-123", request: req(ip) },
      { db: app.db, hmacKey: HMAC_KEY, signedOutLimits: l },
    );
  const attempts = (t: T, email: string) =>
    asAnon(t, async (tx) => {
      const { emailHmac } = await import("@/lib/auth/email");
      const h = emailHmac(email, HMAC_KEY);
      const r = await rows<{ n: number }>(tx, sql`select count(*)::int as n from login_attempt where email_hmac = ${h}`);
      return r[0].n;
    });

  it("admits max, refuses the next one from another center, and writes no attempt row for it", async () => {
    const ip = freshIp();
    const l = limits(2);
    expect(await signIn(A, `a-${randomUUID()}@mau-a.example`, ip, l)).toEqual({ ok: false, error: "invalid" });
    expect(await signIn(B, `b-${randomUUID()}@mau-b.example`, ip, l)).toEqual({ ok: false, error: "invalid" });
    const email = `c-${randomUUID()}@mau-a.example`;
    expect(await signIn(A, email, ip, l)).toEqual({ ok: false, error: "rate_limited" });
    expect(await attempts(A, email)).toBe(0);
    // Another IP is not affected.
    expect((await auditMeta(A, "auth.sign_in_failed", ip)).length).toBe(1);
    expect(await signIn(A, email, freshIp(), l)).toEqual({ ok: false, error: "invalid" });
  });

  it("never refuses an unknown IP or when off", async () => {
    for (let i = 0; i < 3; i++) {
      expect(await signIn(A, `n-${randomUUID()}@mau-a.example`, null, limits(1))).toEqual({ ok: false, error: "invalid" });
    }
    const ip = freshIp();
    for (let i = 0; i < 3; i++) {
      expect(await signIn(A, `o-${randomUUID()}@mau-a.example`, ip, limits(1, false))).toEqual({ ok: false, error: "invalid" });
    }
  });
});

describe("portal code request and check", () => {
  const request = (t: T, p: string, ip: string | null, l: SignedOutIpLimits) =>
    requestPortalCode({ tenantId: t.id, phone: p, request: req(ip) }, { db: app.db, hmacKey: OTP_KEY, route: "sms", signedOutLimits: l });
  const check = (t: T, p: string, ip: string | null, l: SignedOutIpLimits) =>
    verifyPortalCode({ tenantId: t.id, phone: p, code: "123456", request: req(ip) }, { db: app.db, hmacKey: OTP_KEY, route: "sms", signedOutLimits: l });
  const codeRows = (t: T, p: string) =>
    asAnon(t, async (tx) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from one_time_code where phone = ${p}`))[0].n);

  it("code requests: counted across centers, refused without a code row", async () => {
    const ip = freshIp();
    const l = limits(2);
    expect((await request(A, phone(), ip, l)).ok).toBe(true);
    expect((await request(B, phone(), ip, l)).ok).toBe(true);
    const p = phone();
    expect(await request(A, p, ip, l)).toEqual({ ok: false, error: "rate_limited" });
    expect(await codeRows(A, p)).toBe(0);
    expect((await auditMeta(A, "portal.sign_in_failed", ip)).length).toBeGreaterThan(0);
    expect(await request(A, p, null, limits(1))).toMatchObject({ ok: true });
    expect(await request(A, phone(), ip, limits(1, false))).toMatchObject({ ok: true });
  });

  it("code checks: counted across centers, refused before any code row is read", async () => {
    const ip = freshIp();
    const l = limits(2);
    expect(await check(A, phone(), ip, l)).toEqual({ ok: false, error: "code_expired" });
    expect(await check(B, phone(), ip, l)).toEqual({ ok: false, error: "code_expired" });
    expect(await check(A, phone(), ip, l)).toEqual({ ok: false, error: "rate_limited" });
    expect(await check(A, phone(), null, limits(1))).toEqual({ ok: false, error: "code_expired" });
    expect(await check(A, phone(), ip, limits(1, false))).toEqual({ ok: false, error: "code_expired" });
  });
});

describe("portal link", () => {
  const redeem = (t: T, ip: string | null, l: SignedOutIpLimits) =>
    redeemPortalLink({ tenantId: t.id, linkToken: generatePortalLinkToken(), request: req(ip) }, { db: app.db, signedOutLimits: l });

  it("admits max, refuses the next one from another center", async () => {
    const ip = freshIp();
    const l = limits(2);
    expect((await redeem(A, ip, l)).outcome).toBe("not_found");
    expect((await redeem(B, ip, l)).outcome).toBe("not_found");
    expect((await redeem(A, ip, l)).outcome).toBe("rate_limited");
    expect((await redeem(A, null, limits(1))).outcome).toBe("not_found");
    expect((await redeem(A, ip, limits(1, false))).outcome).toBe("not_found");
  });
});

describe("password reset request", () => {
  const ask = (t: T, email: string, ip: string | null, l: SignedOutIpLimits) =>
    requestPasswordReset(
      { tenantId: t.id, email, request: req(ip) },
      { db: app.db, hmacKey: HMAC_KEY, jobs: noJobs, signedOutLimits: l, limits: { maxPerEmail: 100, maxPerIp: 100, windowMinutes: 60 } },
    );

  it("admits max, answers throttled for the next one from another center, audits allCenters", async () => {
    const ip = freshIp();
    const l = limits(2);
    expect((await ask(A, `x-${randomUUID()}@mau-a.example`, ip, l)).outcome).toBe("unknown_account");
    expect((await ask(B, `y-${randomUUID()}@mau-b.example`, ip, l)).outcome).toBe("unknown_account");
    expect((await ask(A, `z-${randomUUID()}@mau-a.example`, ip, l)).outcome).toBe("throttled");
    expect((await auditMeta(A, "auth.password_reset_requested", ip)).length).toBeGreaterThan(0);
    expect((await ask(A, `w-${randomUUID()}@mau-a.example`, null, limits(1))).outcome).toBe("unknown_account");
    expect((await ask(A, `v-${randomUUID()}@mau-a.example`, ip, limits(1, false))).outcome).toBe("unknown_account");
  });

  it("does not count an address that is not looked up (empty or over-long)", async () => {
    const ip = freshIp();
    const l = limits(1);
    expect((await ask(A, "", ip, l)).outcome).toBe("unknown_account");
    expect((await ask(A, "x".repeat(300) + "@mau-a.example", ip, l)).outcome).toBe("unknown_account");
    expect((await ask(A, `q-${randomUUID()}@mau-a.example`, ip, l)).outcome).toBe("unknown_account");
  });
});

describe("cleanSignedOutIpHits", () => {
  it("runs as the system actor without a tenant and returns a count of deleted windows", async () => {
    const { cleanSignedOutIpHits } = await import("@/db/platform");
    const n = await cleanSignedOutIpHits(app.db);
    expect(Number.isInteger(n)).toBe(true);
    expect(n).toBeGreaterThanOrEqual(0);
  });
});
