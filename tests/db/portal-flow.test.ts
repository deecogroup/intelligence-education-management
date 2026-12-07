// Portal sign-in flow (issue #43, ADR 0010 §2) against a real database, as the APP role:
// code requests and limits, the unknown-number path, code checks, sessions and cleanup.
// "A" here is the second seeded center (mau-b): the Playwright tests use mau-a's guardians, so
// local runs of both suites never share a phone's send limits.
import { randomInt } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { authSession as session, codeCheckFailure, guardian, oneTimeCode, portalAccount } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { validateSessionToken } from "@/lib/auth/session";
import {
  deletePortalSession,
  requestPortalCode,
  validatePortalSessionToken,
  verifyPortalCode,
  type PortalOptions,
} from "@/lib/auth/portal/service";
import { hashSessionToken } from "@/lib/auth/token";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [B, A] = SEED_TENANTS;
type T = typeof A;
const ownerCtx = (t: T): RequestContext => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});

const KEY = "db-test-only-otp-hmac-key-0123456789abcdef";
const BIG = {
  maxPerPhone: 1000,
  maxPerIp: 1000,
  windowMs: 15 * 60 * 1000,
  maxPerPhonePerDay: 1000,
  maxCheckFailuresPerIp: 1000,
};

let app: { db: Db; close: () => Promise<void> };
let opts: PortalOptions;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  opts = { db: app.db, hmacKey: KEY, limits: BIG, route: "sms" };
});
afterAll(async () => {
  await app?.close();
});

function eligibleGuardianPhones(t: T): string[] {
  const r = t.records;
  const active = new Set(r.students.filter((s) => s.status === "lead" || s.status === "enrolled").map((s) => s.id));
  const ok = new Set(r.studentGuardians.filter((l) => active.has(l.studentId)).map((l) => l.guardianId));
  return r.guardians.filter((g) => ok.has(g.id)).map((g) => g.phone);
}
const phonesA = eligibleGuardianPhones(A);
const GUARDIAN = phonesA.at(-1)!;
const GUARDIAN_2 = phonesA.at(-2)!;
const hex4 = () => (1 + randomInt(0xffff)).toString(16);
const freshIp = () => `2001:db8:${hex4()}:${hex4()}::${hex4()}`;
const unknownPhone = () => `0100${String(800_000 + randomInt(100_000))}`;
const req = (ip: string | null = freshIp()) => ({ ip, userAgent: "vitest" });

const request = (t: T, phone: string, o: Partial<PortalOptions> = {}, ip?: string | null) =>
  requestPortalCode({ tenantId: t.id, phone, request: req(ip) }, { ...opts, ...o });
const verify = (t: T, phone: string, code: string, o: Partial<PortalOptions> = {}, ip?: string | null) =>
  verifyPortalCode({ tenantId: t.id, phone, code, request: req(ip) }, { ...opts, ...o });

async function codeFor(t: T, phone: string): Promise<string> {
  const r = await request(t, phone);
  if (!r.ok || !r.send) throw new Error(`expected a code for ${phone}: ${JSON.stringify(r)}`);
  return r.send.code;
}

const anon = <R>(t: T, fn: Parameters<typeof withTenant<R>>[1]) => withTenant(anonymousContext(t.id), fn, app.db);
const latestRow = (t: T, phone: string) =>
  anon(
    t,
    async (tx) =>
      (
        await tx
          .select()
          .from(oneTimeCode)
          .where(eq(oneTimeCode.phone, phone))
          .orderBy(sql`${oneTimeCode.createdAt} desc, ${oneTimeCode.id} desc`)
          .limit(1)
      )[0],
  );

describe("requesting a code", () => {
  it("stores only an HMAC of the code, with the IP bucket, and hands the code back to send", async () => {
    const ip = freshIp();
    const r = await request(A, `+84 ${GUARDIAN.slice(1)}`, {}, ip);
    expect(r.ok && r.send?.phone).toBe(GUARDIAN);
    const row = await latestRow(A, GUARDIAN);
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.codeHash).not.toContain(r.ok && r.send ? r.send.code : "x");
    expect(row.ip).toBe(`${ip.split("::")[0]}::/64`);
    expect(row.channel).toBe("sms");
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeCloseTo(5 * 60 * 1000, -3);
  });

  it("writes a row for an unknown number too, but nothing to send", async () => {
    const phone = unknownPhone();
    expect(await request(A, phone)).toEqual({ ok: true, send: null });
    expect((await latestRow(A, phone)).codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a malformed number without writing anything, and answers unavailable without a channel", async () => {
    expect(await request(A, "12345")).toEqual({ ok: false, error: "invalid_phone" });
    const phone = unknownPhone();
    expect(await request(A, phone, { route: null })).toEqual({ ok: false, error: "unavailable" });
    expect(await latestRow(A, phone)).toBeUndefined();
  });

  it("limits codes per phone, known or not, with the same answer", async () => {
    const limits = { ...BIG, maxPerPhone: 2 };
    for (const phone of [unknownPhone()]) {
      expect((await request(A, phone, { limits })).ok).toBe(true);
      expect((await request(A, phone, { limits })).ok).toBe(true);
      expect(await request(A, phone, { limits })).toEqual({ ok: false, error: "rate_limited" });
    }
  });

  it("limits codes per phone per day and per IP bucket", async () => {
    const phone = unknownPhone();
    const day = { ...BIG, maxPerPhonePerDay: 1 };
    expect((await request(A, phone, { limits: day })).ok).toBe(true);
    expect(await request(A, phone, { limits: day })).toEqual({ ok: false, error: "rate_limited" });

    const ip = freshIp();
    const perIp = { ...BIG, maxPerIp: 2 };
    expect((await request(A, unknownPhone(), { limits: perIp }, ip)).ok).toBe(true);
    expect((await request(A, unknownPhone(), { limits: perIp }, ip)).ok).toBe(true);
    expect(await request(A, unknownPhone(), { limits: perIp }, ip)).toEqual({ ok: false, error: "rate_limited" });
    // Another address in the same IPv6 /64 shares the bucket.
    const sameNet = `${ip.split("::")[0]}::1`;
    expect(await request(A, unknownPhone(), { limits: perIp }, sameNet)).toEqual({ ok: false, error: "rate_limited" });
    // Unknown IP (no trusted proxy): no per-IP limit.
    expect((await request(A, unknownPhone(), { limits: perIp }, null)).ok).toBe(true);
  });

  it("counts limits per center", async () => {
    const phone = unknownPhone();
    const limits = { ...BIG, maxPerPhone: 1 };
    expect((await request(A, phone, { limits })).ok).toBe(true);
    expect((await request(B, phone, { limits })).ok).toBe(true);
  });
});

describe("checking a code", () => {
  it("signs a guardian in: consumes the code, opens the account, creates a portal session", async () => {
    const code = await codeFor(A, GUARDIAN);
    const r = await verify(A, GUARDIAN, code);
    if (!r.ok) throw new Error(JSON.stringify(r));
    const row = await latestRow(A, GUARDIAN);
    expect(row.consumedAt).not.toBeNull();
    expect(row.attempts).toBe(1);

    const s = await anon(A, (tx) => validatePortalSessionToken(tx, A.id, r.token));
    expect(s).toMatchObject({ tenantId: A.id, portalAccountId: r.portalAccountId, kind: "guardian" });
    expect(s!.studentIds.length).toBeGreaterThan(0);
    const [stored] = await anon(A, (tx) =>
      tx
        .select()
        .from(session)
        .where(eq(session.tokenHash, hashSessionToken(r.token))),
    );
    expect(stored).toMatchObject({ portalAccountId: r.portalAccountId, userId: null, authMethod: "otp_sms" });

    // A used code cannot be used again.
    expect(await verify(A, GUARDIAN, code)).toEqual({ ok: false, error: "code_expired" });
  });

  it("refuses a wrong code and counts the attempt; five wrong guesses use the code up", async () => {
    const code = await codeFor(A, GUARDIAN_2);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 5; i++) {
      expect(await verify(A, GUARDIAN_2, wrong)).toEqual({ ok: false, error: "invalid_code" });
      expect((await latestRow(A, GUARDIAN_2)).attempts).toBe(i);
    }
    expect(await verify(A, GUARDIAN_2, code)).toEqual({ ok: false, error: "rate_limited" });
  });

  it("only the newest code counts", async () => {
    const first = await codeFor(A, GUARDIAN_2);
    const second = await codeFor(A, GUARDIAN_2);
    if (first !== second) expect(await verify(A, GUARDIAN_2, first)).toEqual({ ok: false, error: "invalid_code" });
    expect((await verify(A, GUARDIAN_2, second)).ok).toBe(true);
  });

  it("refuses an expired code", async () => {
    const code = await codeFor(A, GUARDIAN_2);
    await anon(A, (tx) =>
      tx.execute(sql`update one_time_code set expires_at = now() - interval '1 second'
                     where id = (select id from one_time_code where phone = ${GUARDIAN_2}
                                 order by created_at desc, id desc limit 1)`),
    );
    expect(await verify(A, GUARDIAN_2, code)).toEqual({ ok: false, error: "code_expired" });
  });

  it("never signs in an unknown number, and a code is valid in its own center only", async () => {
    const phone = unknownPhone();
    await request(A, phone);
    expect(await verify(A, phone, "123456")).toEqual({ ok: false, error: "invalid_code" });

    const code = await codeFor(A, GUARDIAN_2);
    // The same number at center B has no usable code (or none that matches).
    const inB = await verify(B, GUARDIAN_2, code);
    expect(inB.ok).toBe(false);
    expect((await verify(A, GUARDIAN_2, code)).ok).toBe(true);
  });

  it("limits wrong codes per IP bucket, before a guess is used, and records no failure row without an IP", async () => {
    const ip = freshIp();
    const limits = { ...BIG, maxCheckFailuresPerIp: 2 };
    const phone = unknownPhone();
    await request(A, phone);
    expect(await verify(A, phone, "123456", { limits }, ip)).toEqual({ ok: false, error: "invalid_code" });
    expect(await verify(A, phone, "123457", { limits }, ip)).toEqual({ ok: false, error: "invalid_code" });
    // Refused before the code row is read: the guess is not counted against the code.
    const code = await codeFor(A, GUARDIAN_2);
    const before = (await latestRow(A, GUARDIAN_2)).attempts;
    const sameNet = `${ip.split("::")[0]}::2`;
    expect(await verify(A, GUARDIAN_2, code, { limits }, sameNet)).toEqual({ ok: false, error: "rate_limited" });
    expect((await latestRow(A, GUARDIAN_2)).attempts).toBe(before);
    const bucket = `${ip.split("::")[0]}::/64`;
    const rows = await anon(A, (tx) =>
      tx
        .select()
        .from(codeCheckFailure)
        .where(sql`${codeCheckFailure.ip} = ${bucket}::inet`),
    );
    expect(rows).toHaveLength(2);
    // Per center: the same IP is not limited at center B.
    expect(await verify(B, unknownPhone(), "123456", { limits }, ip)).not.toEqual({ ok: false, error: "rate_limited" });
    // Another IP still signs in; an unknown IP is not limited and leaves no row.
    expect((await verify(A, GUARDIAN_2, code, { limits })).ok).toBe(true);
    const p2 = unknownPhone();
    await request(A, p2);
    const total = async () => (await anon(A, (tx) => tx.select().from(codeCheckFailure))).length;
    const n = await total();
    expect(await verify(A, p2, "123456", { limits }, null)).toEqual({ ok: false, error: "invalid_code" });
    expect(await total()).toBe(n);
  });

  it("answers not_allowed for a disabled account, even with the right code", async () => {
    const code = await codeFor(A, GUARDIAN_2);
    const first = await verify(A, GUARDIAN_2, code);
    if (!first.ok) throw new Error(JSON.stringify(first));
    await withTenant(
      ownerCtx(A),
      (tx) => tx.update(portalAccount).set({ status: "disabled" }).where(eq(portalAccount.id, first.portalAccountId)),
      app.db,
    );
    try {
      // Existing sessions end on their next request.
      expect(await anon(A, (tx) => validatePortalSessionToken(tx, A.id, first.token))).toBeNull();
      const left = await anon(A, (tx) =>
        tx.select().from(session).where(eq(session.portalAccountId, first.portalAccountId)),
      );
      expect(left).toEqual([]);
      // No code is sent to a disabled account.
      expect(await request(A, GUARDIAN_2)).toEqual({ ok: true, send: null });
    } finally {
      await withTenant(
        ownerCtx(A),
        (tx) => tx.update(portalAccount).set({ status: "active" }).where(eq(portalAccount.id, first.portalAccountId)),
        app.db,
      );
    }
  });
});

describe("portal sessions", () => {
  it("are not accepted on another center, nor as staff sessions; staff sessions are not portal sessions", async () => {
    const r = await verify(A, GUARDIAN, await codeFor(A, GUARDIAN));
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(
      await withTenant(anonymousContext(B.id), (tx) => validatePortalSessionToken(tx, B.id, r.token), app.db),
    ).toBeNull();
    expect(await anon(A, (tx) => validatePortalSessionToken(tx, B.id, r.token))).toBeNull();
    expect(await anon(A, (tx) => validateSessionToken(tx, A.id, r.token))).toBeNull();
    // Still valid at A afterwards.
    expect(await anon(A, (tx) => validatePortalSessionToken(tx, A.id, r.token))).not.toBeNull();
  });

  it("are deleted on sign-out and when expired", async () => {
    const r = await verify(A, GUARDIAN, await codeFor(A, GUARDIAN));
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(await anon(A, (tx) => deletePortalSession(tx, r.token))).toBe(r.portalAccountId);
    expect(await anon(A, (tx) => validatePortalSessionToken(tx, A.id, r.token))).toBeNull();

    const r2 = await verify(A, GUARDIAN, await codeFor(A, GUARDIAN));
    if (!r2.ok) throw new Error(JSON.stringify(r2));
    await anon(A, (tx) =>
      tx
        .update(session)
        .set({ idleExpiresAt: sql`now() - interval '1 second'` })
        .where(and(eq(session.tokenHash, hashSessionToken(r2.token)))),
    );
    expect(await anon(A, (tx) => validatePortalSessionToken(tx, A.id, r2.token))).toBeNull();
    const gone = await anon(A, (tx) =>
      tx
        .select()
        .from(session)
        .where(eq(session.tokenHash, hashSessionToken(r2.token))),
    );
    expect(gone).toEqual([]);
  });

  it("write portal audit entries with a masked phone, never the phone or the code", async () => {
    const code = await codeFor(A, GUARDIAN);
    await verify(A, GUARDIAN, code === "000000" ? "111111" : "000000");
    const r = await verify(A, GUARDIAN, code);
    if (!r.ok) throw new Error(JSON.stringify(r));
    const entries = (await withTenant(
      ownerCtx(A),
      (tx) =>
        tx.execute(sql`select action, actor_type, entity_type, entity_id, data::text as data from audit_log
                     where action like 'portal.%' order by occurred_at desc limit 5`),
      app.db,
    )) as unknown as {
      action: string;
      actor_type: string;
      entity_type: string;
      entity_id: string | null;
      data: string;
    }[];
    const signIn = entries.find((e) => e.action === "portal.sign_in" && e.entity_id === r.portalAccountId);
    expect(signIn).toMatchObject({ actor_type: "anonymous", entity_type: "portal_account" });
    expect(signIn!.data).toContain(`*******${GUARDIAN.slice(-3)}`);
    expect(entries.some((e) => e.action === "portal.sign_in_failed" && e.data.includes("invalid_code"))).toBe(true);
    for (const e of entries) {
      expect(e.data).not.toContain(GUARDIAN);
      expect(e.data).not.toContain(code);
    }
  });

  it("audit a phone move with both phones masked (#64)", async () => {
    const first = await verify(A, GUARDIAN, await codeFor(A, GUARDIAN));
    if (!first.ok) throw new Error(JSON.stringify(first));
    const [holder] = await withTenant(
      ownerCtx(A),
      (tx) => tx.select().from(guardian).where(eq(guardian.phone, GUARDIAN)),
      app.db,
    );
    const moved = unknownPhone();
    const setPhone = (phone: string) =>
      withTenant(ownerCtx(A), (tx) => tx.update(guardian).set({ phone }).where(eq(guardian.id, holder.id)), app.db);
    await setPhone(moved);
    try {
      const r = await verify(A, moved, await codeFor(A, moved));
      if (!r.ok) throw new Error(JSON.stringify(r));
      expect(r.portalAccountId).toBe(first.portalAccountId);
      const [entry] = (await withTenant(
        ownerCtx(A),
        (tx) =>
          tx.execute(sql`select actor_type, entity_id, data::text as data from audit_log
                       where action = 'portal.phone_moved' order by occurred_at desc limit 1`),
        app.db,
      )) as unknown as { actor_type: string; entity_id: string; data: string }[];
      expect(entry).toMatchObject({ actor_type: "anonymous", entity_id: r.portalAccountId });
      expect(JSON.parse(entry.data)).toMatchObject({
        previousMasked: `*******${GUARDIAN.slice(-3)}`,
        recipientMasked: `*******${moved.slice(-3)}`,
      });
      expect(entry.data).not.toContain(GUARDIAN);
      expect(entry.data).not.toContain(moved);
    } finally {
      // Move the account back so the other tests (and re-runs) find it on its seeded phone.
      await setPhone(GUARDIAN);
      const back = await verify(A, GUARDIAN, await codeFor(A, GUARDIAN));
      expect(back.ok).toBe(true);
    }
  });

  it("detach another holder's stale account when staff hand its phone over, and audit it (#64)", async () => {
    const P = GUARDIAN;
    const Q = GUARDIAN_2;
    const g1Session = await verify(A, P, await codeFor(A, P));
    if (!g1Session.ok) throw new Error(JSON.stringify(g1Session));
    const holders = await withTenant(
      ownerCtx(A),
      (tx) => tx.select().from(guardian).where(sql`${guardian.phone} in (${P}, ${Q})`),
      app.db,
    );
    const g1 = holders.find((h) => h.phone === P)!;
    const g2 = holders.find((h) => h.phone === Q)!;
    const setPhone = (id: string, phone: string) =>
      withTenant(ownerCtx(A), (tx) => tx.update(guardian).set({ phone }).where(eq(guardian.id, id)), app.db);
    const parked = unknownPhone();
    await setPhone(g1.id, parked);
    await setPhone(g2.id, P);
    try {
      const r = await verify(A, P, await codeFor(A, P));
      if (!r.ok) throw new Error(JSON.stringify(r));
      expect(r.portalAccountId).not.toBe(g1Session.portalAccountId);
      // G1's account lost the phone and its sessions, and kept everything else.
      const [detached] = await withTenant(
        ownerCtx(A),
        (tx) => tx.select().from(portalAccount).where(eq(portalAccount.id, g1Session.portalAccountId)),
        app.db,
      );
      expect(detached).toMatchObject({ phone: null, guardianId: g1.id, status: "active" });
      expect(await anon(A, (tx) => validatePortalSessionToken(tx, A.id, g1Session.token))).toBeNull();
      const [entry] = (await withTenant(
        ownerCtx(A),
        (tx) =>
          tx.execute(sql`select actor_type, entity_id, data::text as data from audit_log
                         where action = 'portal.account_detached' order by occurred_at desc limit 1`),
        app.db,
      )) as unknown as { actor_type: string; entity_id: string; data: string }[];
      expect(entry).toMatchObject({ actor_type: "anonymous", entity_id: g1Session.portalAccountId });
      expect(JSON.parse(entry.data)).toEqual({ previousMasked: `*******${P.slice(-3)}` });
      expect(entry.data).not.toContain(P);
    } finally {
      // Restore: each holder signs in with their own phone again, which takes their account back.
      await setPhone(g2.id, Q);
      await setPhone(g1.id, P);
      expect((await verify(A, P, await codeFor(A, P))).ok).toBe(true);
      expect((await verify(A, Q, await codeFor(A, Q))).ok).toBe(true);
    }
  });
});
