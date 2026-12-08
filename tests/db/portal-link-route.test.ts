// Signed portal links, the app side (issue #79, ADR 0010 §4): redeemPortalLink() against a real
// database as the APP role. The database rules themselves are in portal-links.test.ts; this
// checks what the app adds: the session (auth_method portal_link), the audit entries, the
// per-IP throttle shared with code checks, and that no token or full phone reaches the audit log.
// Uses the seeded portal account of mau-b (committed: sessions, links and audit rows stay).
import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import { anonymousContext } from "@/db/context";
import { withTenant } from "@/db/tenant";
import { redeemPortalLink } from "@/lib/auth/portal/link";
import { generatePortalLinkToken } from "@/lib/auth/portal/link-contract";
import { validatePortalSessionToken } from "@/lib/auth/portal/service";
import { hashSessionToken } from "@/lib/auth/token";
import { env } from "@/lib/env";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { mintPortalLink } from "../e2e/db";

const [A, B] = SEED_TENANTS;
const account = B.records.portalAccount;
const owner = B.users.find((u) => u.role === "owner")!;
const MASKED = `*******${account.phone.slice(-3)}`;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

const hex4 = () => (1 + randomInt(0xffff)).toString(16);
const freshIp = () => `2001:db8:${hex4()}:${hex4()}::${hex4()}`;
const req = (ip: string | null = freshIp()) => ({ ip, userAgent: `vitest-${hex4()}${hex4()}` });
const mint = async (targetPath = "/portal/learning") => {
  const token = await mintPortalLink(B, { guardianPhone: account.phone, studentId: account.studentIds[0], targetPath });
  if (!token) throw new Error("no link minted: is the seed portal account of mau-b in place?");
  return token;
};
const redeem = (tenant: typeof B, linkToken: string | null, request = req(), previousSessionToken?: string | null) =>
  redeemPortalLink({ tenantId: tenant.id, linkToken, request, previousSessionToken }, { db: app.db });
const anon = <R>(t: typeof B, fn: Parameters<typeof withTenant<R>>[1]) => withTenant(anonymousContext(t.id), fn, app.db);

type AuditRow = { action: string; entity_id: string | null; data: Record<string, unknown> | null };
const auditFor = (userAgent: string) =>
  anon(B, async (tx) =>
    (await tx.execute(sql`select action, entity_id::text, data from audit_log where user_agent = ${userAgent} order by id`)) as unknown as AuditRow[],
  );

describe("redeemPortalLink: signing in", () => {
  it("opens a portal session with auth_method portal_link, audits it, and answers 'used' the second time", async () => {
    const token = await mint();
    const request = req();
    const r = await redeem(B, token, request);
    if (r.outcome !== "signed_in") throw new Error(`expected signed_in, got ${r.outcome}`);
    expect(r.targetPath).toBe("/portal/learning");
    expect(r.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const [row] = await anon(B, async (tx) =>
      (await tx.execute(
        sql`select auth_method, portal_account_id::text as account, user_id from session where token_hash = ${hashSessionToken(r.token)}`,
      )) as unknown as { auth_method: string; account: string; user_id: string | null }[],
    );
    expect(row).toEqual({ auth_method: "portal_link", account: account.id, user_id: null });
    const session = await anon(B, (tx) => validatePortalSessionToken(tx, B.id, r.token));
    expect(session?.portalAccountId).toBe(account.id);
    expect([...(session?.studentIds ?? [])].sort()).toEqual([...account.studentIds].sort());

    const audit = await auditFor(request.userAgent);
    expect(audit).toEqual([{ action: "portal.link_sign_in", entity_id: account.id, data: { method: "portal_link", recipientMasked: MASKED } }]);
    expect(JSON.stringify(audit)).not.toContain(token);
    expect(JSON.stringify(audit)).not.toContain(account.phone);

    // Used: the sign-in page's answer. The full phone is in the result (server side only), the
    // masked one is what a page may show; nothing new is audited and nothing is counted.
    const again = await redeem(B, token, request);
    expect(again).toEqual({ outcome: "used", targetPath: "/portal/learning", phoneMasked: MASKED, phone: account.phone });
    expect(await auditFor(request.userAgent)).toHaveLength(1);
  });

  it("ends the browser's previous portal session", async () => {
    const first = await redeem(B, await mint());
    const second = await redeem(B, await mint(), req(), first.outcome === "signed_in" ? first.token : null);
    expect(second.outcome).toBe("signed_in");
    if (first.outcome !== "signed_in") throw new Error("first link did not sign in");
    expect(await anon(B, (tx) => validatePortalSessionToken(tx, B.id, first.token))).toBeNull();
  });

  it("works without a known client IP (no per-IP count)", async () => {
    expect((await redeem(B, await mint(), req(null))).outcome).toBe("signed_in");
  });
});

describe("redeemPortalLink: refusals", () => {
  it("answers not_found for a malformed token without a query, and for another center's link", async () => {
    const ip = freshIp();
    for (const bad of [null, "", "short", "x".repeat(80), "a b".padEnd(43, "c")]) {
      expect((await redeem(B, bad, req(ip))).outcome, String(bad)).toBe("not_found");
    }
    const failures = () =>
      anon(B, async (tx) => ((await tx.execute(sql`select count(*)::int as n from code_check_failure where ip = ${`${ip.split("::")[0]}::/64`}::inet`)) as unknown as { n: number }[])[0].n);
    expect(await failures()).toBe(0);

    const token = await mint();
    expect((await redeem(A, token, req(ip))).outcome).toBe("not_found");
    expect(await failures()).toBe(0); // another IP bucket is not involved: this was center A's count
    // The link is still good in its own center.
    expect((await redeem(B, token)).outcome).toBe("signed_in");
  });

  it("throttles unknown tokens per IP like code checks, then refuses even a good link", async () => {
    const ip = freshIp();
    const limit = env().OTP_MAX_CHECK_FAILURES_PER_IP;
    for (let i = 0; i < limit; i++) expect((await redeem(B, generatePortalLinkToken(), req(ip))).outcome).toBe("not_found");
    expect((await redeem(B, generatePortalLinkToken(), req(ip))).outcome).toBe("rate_limited");
    const token = await mint();
    expect((await redeem(B, token, req(ip))).outcome).toBe("rate_limited");
    // Another address: not affected, and the throttled attempt did not use the link up.
    expect((await redeem(B, token, req())).outcome).toBe("signed_in");
  });

  it("refuses an account without access once (audited portal.sign_in_failed), then answers used without a phone", async () => {
    const token = await mint();
    const request = req();
    const setStatus = (status: string) =>
      withTenant(
        { tenantId: B.id, userId: owner.id, role: "owner", branchIds: B.branches.map((b) => b.id) },
        (tx) => tx.execute(sql`update portal_account set status = ${status} where id = ${account.id}`),
        app.db,
      );
    await setStatus("disabled");
    try {
      expect(await redeem(B, token, request)).toEqual({ outcome: "refused", reason: "account_disabled" });
      const audit = await auditFor(request.userAgent);
      expect(audit).toEqual([
        { action: "portal.sign_in_failed", entity_id: account.id, data: { reason: "account_disabled", method: "portal_link", recipientMasked: MASKED } },
      ]);
      expect(JSON.stringify(audit)).not.toContain(token);
      expect(await redeem(B, token, request)).toEqual({ outcome: "used", targetPath: "/portal", phoneMasked: null, phone: null });
      expect(await auditFor(request.userAgent)).toHaveLength(1);
    } finally {
      await setStatus("active");
    }
  });
});
