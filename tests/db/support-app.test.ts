// The app side of platform support access (ADR 0027 §13, PR 6) against the real iem_support login: setup, sign-in,
// the fresh code, withTenant() for a support view, and the operator script. The database rules themselves are in
// support-sign-in.test.ts and support-access.test.ts.
import { inspect } from "node:util";
import { adminSetupComplete } from "@/db/support";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type Db } from "../../src/db/client";
import { withTenant, withTenantSnapshot, withTenantSnapshotWrite } from "../../src/db/tenant";
import type { PlatformContext } from "../../src/db/context";
import { adminIpKey, type AdminKeys } from "../../src/features/support-access/admin/keys";
import { adminSession, endAdminSession } from "../../src/features/support-access/admin/session";
import { completeSetup, startSetup } from "../../src/features/support-access/admin/setup";
import { signInAdmin } from "../../src/features/support-access/admin/sign-in";
import { checkStepUpCode } from "../../src/features/support-access/admin/step-up";
import { base32Decode, totpCode, totpStep } from "../../src/lib/auth/admin/totp";
import { audit } from "../../src/lib/audit/write";
import { hashSessionToken } from "../../src/lib/auth/token";
import {
  checkOtherDatabases, createAccount, disableAccount, listAccounts, resetAccount, unlockAccount,
} from "../../scripts/admin-account-lib.mts";
import { SEED_PASSWORD } from "../../scripts/db/seed-data.mts";
import { A, asAdmin, cleanUp, connect, decide, maintenance, NO_SUPPORT_LOGIN, openVisit, request, viewOpen } from "./support-access-helpers";
import { dbTestEnv } from "./load-env";

// Throws once when a test asks for it, to stand for a request broken off between the two transactions.
const broken = vi.hoisted(() => ({ password: false, code: false }));
vi.mock("../../src/lib/auth/password", async (original) => {
  const actual = await original<typeof import("../../src/lib/auth/password")>();
  return {
    ...actual,
    verifyPassword: (...args: Parameters<typeof actual.verifyPassword>) => {
      if (broken.password) throw new Error("broken off");
      return actual.verifyPassword(...args);
    },
  };
});
vi.mock("../../src/lib/auth/admin/totp", async (original) => {
  const actual = await original<typeof import("../../src/lib/auth/admin/totp")>();
  return {
    ...actual,
    verifyTotp: (...args: Parameters<typeof actual.verifyTotp>) => {
      if (broken.code) throw new Error("broken off");
      return actual.verifyTotp(...args);
    },
  };
});

const env = dbTestEnv();
const PASSWORD = "test-only-support-password";
const keys: AdminKeys = { hmacKey: "test-only-admin-hmac-key-0123456789", totpKey: randomBytes(32).toString("base64") };

describe.skipIf(NO_SUPPORT_LOGIN)("platform support: sign-in, setup and views (ADR 0027)", () => {
  const owner = connect("owner");
  const support = connect("support");
  const app = connect("app");
  let supportDb: { db: Db; close: () => Promise<void> };
  let db: Db;
  let serial = 0;
  let ipSerial = 0;
  const ip = () => `198.51.100.${++ipSerial}`;

  beforeAll(() => {
    supportDb = createDb(env.DATABASE_SUPPORT_URL!, { max: 2 });
    db = supportDb.db;
  });
  beforeEach(async () => {
    broken.password = broken.code = false;
    await cleanUp(owner);
  });
  afterAll(async () => {
    await cleanUp(owner);
    await supportDb.close();
    await Promise.all([owner.end(), support.end(), app.end()]);
  });

  /** The code of the current step, after letting the step be used again (tests run faster than 30 seconds). */
  async function currentCode(secretText: string, email?: string) {
    if (email) {
      await maintenance(owner, (q) => q`update platform_admin_credential set last_totp_step = 0
        where platform_admin_id = (select id from platform_admin where email = ${email})`);
    }
    return totpCode(base32Decode(secretText.replaceAll(" ", "")), totpStep(new Date()));
  }
  const wrongCode = (secretText: string) =>
    totpCode(base32Decode(secretText.replaceAll(" ", "")), totpStep(new Date()) + 100);

  async function newAccount() {
    const email = `ho-tro-${++serial}@example.com`;
    const { token } = await createAccount(owner, email, null);
    const secret = (await startSetup(token, "Trang hỗ trợ", { db, keys }))!;
    return { email, token, secret };
  }
  async function activeAccount() {
    const account = await newAccount();
    const result = await completeSetup(
      { token: account.token, sealed: account.secret.sealed, password: PASSWORD, code: await currentCode(account.secret.secretText) },
      "Trang hỗ trợ",
      { db, keys },
    );
    expect(result).toEqual({ outcome: "ok" });
    return account;
  }
  type Account = Awaited<ReturnType<typeof activeAccount>>;
  const signIn = async (a: Account, over: Partial<{ email: string; password: string; code: string; ip: string }> = {}) =>
    signInAdmin(
      { email: a.email, password: PASSWORD, code: await currentCode(a.secret.secretText, a.email), ip: ip(), ...over },
      { db, keys },
    );
  async function session(a: Account) {
    const result = await signIn(a);
    if (result.outcome !== "ok") throw new Error(result.outcome);
    return { token: result.token, session: (await adminSession(result.token, db))! };
  }
  const state = async (email: string) =>
    maintenance(owner, async (q) => (await q`select status, failed_in_a_row,
      (select count(*)::int from platform_admin_attempt t where t.platform_admin_id = a.id) as attempts,
      (select count(*)::int from platform_admin_attempt t where t.platform_admin_id = a.id and t.used_at is null) as unused
      from platform_admin a where email = ${email}`)[0]);

  describe("setup", () => {
    it("activates the account only with a first correct code, keeping the shown secret after a mistake", async () => {
      const a = await newAccount();
      const input = { token: a.token, sealed: a.secret.sealed, password: PASSWORD, code: wrongCode(a.secret.secretText) };
      const wrong = await completeSetup(input, "Trang hỗ trợ", { db, keys });
      expect(wrong).toEqual({ outcome: "code", secret: a.secret });
      const short = await completeSetup({ ...input, password: "ngan", code: await currentCode(a.secret.secretText) }, "Trang hỗ trợ", { db, keys });
      expect(short.outcome).toBe("password");
      expect(await state(a.email)).toMatchObject({ status: "invited" });

      expect(await completeSetup({ ...input, code: await currentCode(a.secret.secretText) }, "Trang hỗ trợ", { db, keys })).toEqual({ outcome: "ok" });
      const [stored] = await maintenance(owner, (q) => q`select password_hash, totp_secret_encrypted from platform_admin_credential`);
      expect(stored!.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(stored!.totp_secret_encrypted).not.toContain(a.secret.secretText.replaceAll(" ", ""));
      // The link works once.
      expect(await startSetup(a.token, "x", { db, keys })).toBeNull();
      expect((await completeSetup({ ...input, code: await currentCode(a.secret.secretText) }, "x", { db, keys })).outcome).toBe("expired");
    });

    it("gives one answer for an unknown, malformed, replaced or foreign link", async () => {
      const a = await newAccount();
      const b = await newAccount();
      for (const token of ["", "short", "A".repeat(43)]) expect(await startSetup(token, "x", { db, keys }), token).toBeNull();
      // Another link's sealed secret does not open.
      const mixed = { token: a.token, sealed: b.secret.sealed, password: PASSWORD, code: await currentCode(b.secret.secretText) };
      expect((await completeSetup(mixed, "x", { db, keys })).outcome).toBe("expired");
      await resetAccount(owner, a.email);
      expect(await startSetup(a.token, "x", { db, keys })).toBeNull();
    });
  });

  describe("sign-in", () => {
    it("starts a session with password and code; the session ends at sign-out", async () => {
      const a = await activeAccount();
      const { token, session: s } = await session(a);
      expect(s).toMatchObject({ supportCode: expect.stringMatching(/^HT-/), sessionHash: hashSessionToken(token) });
      expect(await adminSession("A".repeat(43), db)).toBeNull();
      await endAdminSession(s, db);
      expect(await adminSession(token, db)).toBeNull();
    });

    it("gives the same answer for every failure, and records an attempt for each", async () => {
      const a = await activeAccount();
      const invited = await newAccount();
      const refused = { outcome: "refused" };
      expect(await signIn(a, { password: "sai-mat-khau-roi-nhe" })).toEqual(refused);
      expect(await signIn(a, { password: "x".repeat(10_000) })).toEqual(refused);
      expect(await signIn(a, { code: wrongCode(a.secret.secretText) })).toEqual(refused);
      expect(await signIn(a, { code: "abc" })).toEqual(refused);
      expect(await signIn(a, { email: "khong-co@example.com" })).toEqual(refused);
      expect(await signIn(invited)).toEqual(refused);
      // A code is accepted once.
      const code = await currentCode(a.secret.secretText, a.email);
      expect((await signInAdmin({ email: a.email, password: PASSWORD, code, ip: ip() }, { db, keys })).outcome).toBe("ok");
      expect(await signInAdmin({ email: a.email, password: PASSWORD, code, ip: ip() }, { db, keys })).toEqual(refused);
      const [{ n, unused }] = await maintenance(owner, (q) => q`select count(*)::int as n, count(*) filter (where used_at is null)::int as unused from platform_admin_attempt`);
      expect({ n, unused }).toEqual({ n: 8, unused: 0 });
    });

    it("lets no center staff in: a staff email and password open nothing, also for an account with the same email", async () => {
      const staff = A.users.map((u) => u.email);
      expect(staff.length).toBeGreaterThan(5);
      for (const email of staff) {
        expect(await signInAdmin({ email, password: SEED_PASSWORD, code: "000000", ip: ip() }, { db, keys }), email).toEqual({ outcome: "refused" });
      }
      expect(await maintenance(owner, async (q) => (await q`select 1 from platform_admin_session`).length)).toBe(0);
      // A support account is its own thing: the staff password of the same address is not its password.
      const email = A.users.find((u) => u.role === "owner")!.email;
      const { token } = await createAccount(owner, email, null);
      const secret = (await startSetup(token, "x", { db, keys }))!;
      expect(await completeSetup({ token, sealed: secret.sealed, password: PASSWORD, code: await currentCode(secret.secretText) }, "x", { db, keys })).toEqual({ outcome: "ok" });
      const code = await currentCode(secret.secretText, email);
      expect(await signInAdmin({ email, password: SEED_PASSWORD, code, ip: ip() }, { db, keys })).toEqual({ outcome: "refused" });
    });

    it("refuses a locked account even with the right password and code, with the same answer", async () => {
      const a = await activeAccount();
      await maintenance(owner, (q) => q`update platform_admin set status = 'locked' where email = ${a.email}`);
      expect(await signIn(a)).toEqual({ outcome: "refused" });
      await unlockAccount(owner, a.email);
      expect((await signIn(a)).outcome).toBe("ok");
    });

    it("counts every spelling of an email together, and unknown emails like known ones", async () => {
      const a = await activeAccount();
      for (const email of [a.email, "khong-co@example.com"]) {
        const spellings = [email, ` ${email}`, email.toUpperCase(), `${email}\t`, `  ${email.toUpperCase()}  `];
        for (const spelling of spellings) expect((await signIn(a, { email: spelling, password: "sai-mat-khau-roi-nhe" })).outcome, spelling).toBe("refused");
        expect(await signIn(a, { email })).toEqual({ outcome: "too_many_attempts" });
      }
    });

    it("limits one address across emails", async () => {
      const a = await activeAccount();
      const from = ip();
      for (let i = 0; i < 5; i++) await signIn(a, { email: `khong-co-${i}@example.com`, ip: from });
      expect(await signIn(a, { ip: from })).toEqual({ outcome: "too_many_attempts" });
    });

    it("keeps the counted attempt when the request breaks off before the check ends", async () => {
      const a = await activeAccount();
      broken.password = true;
      await expect(signIn(a)).rejects.toThrow("broken off");
      expect(await state(a.email)).toMatchObject({ failed_in_a_row: 1, attempts: 1, unused: 1 });
    });
  });

  describe("the fresh code", () => {
    it("opens a visit with a new code of this session only", async () => {
      const a = await activeAccount();
      const { session: s } = await session(a);
      const { id } = await request(support, s.sessionHash);
      expect(await decide(app, id)).toBe("ok");
      const bad = await checkStepUpCode(s, { code: wrongCode(a.secret.secretText), ip: ip() }, { db, keys });
      expect(bad).toMatchObject({ outcome: "ok", verified: false, step: null });
      const good = await checkStepUpCode(s, { code: await currentCode(a.secret.secretText, a.email), ip: ip() }, { db, keys });
      if (good.outcome !== "ok") throw new Error(good.outcome);
      expect(good.verified).toBe(true);
      const [row] = await asAdmin(support, s.sessionHash, (q) => q`select outcome from app_support_visit_open(${id}, ${good.attemptId}, ${good.verified}, ${good.step})`);
      expect(row!.outcome).toBe("ok");
    });

    it("is counted before the code is checked, and needs a session", async () => {
      const a = await activeAccount();
      const { session: s } = await session(a);
      broken.code = true;
      await expect(checkStepUpCode(s, { code: "000000", ip: ip() }, { db, keys })).rejects.toThrow("broken off");
      expect(await state(a.email)).toMatchObject({ failed_in_a_row: 1, unused: 1 });
      broken.code = false;
      await endAdminSession(s, db);
      expect(await checkStepUpCode(s, { code: "000000", ip: ip() }, { db, keys })).toEqual({ outcome: "no_session" });
      expect(adminIpKey("203.0.113.1", keys.hmacKey)).toHaveLength(32);
    });
  });

  describe("withTenant() for a support view", () => {
    async function view() {
      const a = await activeAccount();
      const { session: s } = await session(a);
      // The helper opens with its own fresh code.
      await maintenance(owner, (q) => q`update platform_admin_credential set last_totp_step = 0`);
      const [admin] = await maintenance(owner, (q) => q<{ id: string }[]>`select id from platform_admin where email = ${a.email}`);
      const id = await openVisit({ owner, support, app }, { id: admin!.id, code: s.supportCode, email: a.email, emailHmac: Buffer.alloc(32) }, s.sessionHash);
      const opened = await viewOpen(support, s.sessionHash, id);
      const ctx: PlatformContext = {
        actorType: "platform", tenantId: A.id, userId: null, role: null, branchIds: [], platformAdminId: admin!.id,
        supportAccessId: id, supportViewId: opened.view_id!, adminSessionHash: s.sessionHash,
      };
      return ctx;
    }

    it("reads on the support login, READ ONLY, with a 15 second limit", async () => {
      const ctx = await view();
      const [settings] = await withTenant(ctx, async (tx) => (await tx.execute(sql`select session_user as who, current_setting('transaction_read_only') as ro,
        current_setting('statement_timeout') as timeout, current_setting('app.actor_type') as actor`)) as unknown as Record<string, string>[], db);
      expect(settings).toEqual({ who: "iem_support", ro: "on", timeout: "15s", actor: "platform" });
      const rows = (await withTenant(ctx, (tx) => tx.execute(sql`select subdomain from app_support_read_overview()`), db)) as unknown as { subdomain: string }[];
      expect(rows.map((r) => r.subdomain)).toEqual(["mau-a"]);
    });

    it("cannot be used for a snapshot or an audit entry", async () => {
      const ctx = await view();
      const fn = async () => 1;
      await expect(withTenantSnapshot(ctx, fn, db)).rejects.toThrow(/platform/);
      await expect(withTenantSnapshotWrite(ctx, fn, db)).rejects.toThrow(/platform/);
      await expect(audit(ctx, "student.viewed", "student", A.id)).rejects.toThrow(/platform/);
      await expect(withTenant(ctx, (tx) => tx.execute(sql`select 1 from student`), db)).rejects.toThrow();
    });
  });

  describe("a failed database call", () => {
    const everything = (e: Error) => `${e.stack}\n${inspect(e, { showHidden: true, depth: Infinity })}`;
    const failure = (call: Promise<unknown>) => call.then(() => null, (e: Error) => e);

    it("throws the function's name and SQLSTATE and none of the inputs", async () => {
      const [tokenHash, passwordHash, secret] = ["c3".repeat(32), "$argon2id$test-only-password-hash", "v1.test-only-sealed-secret"];
      // A step that is no number makes PostgreSQL refuse the parameters.
      const error = await failure(adminSetupComplete({ tokenHash, passwordHash, totpSecretEncrypted: secret, step: "x" as never }, db));
      expect(error).toMatchObject({ fn: "app_admin_setup_complete", code: "22P02" });
      expect(error!.cause).toBeUndefined();
      for (const value of [tokenHash, passwordHash, secret]) expect(everything(error!)).not.toContain(value);
    });
  });

  describe("the operator script", () => {
    it("creates, resets, unlocks and disables accounts, ending their sessions", async () => {
      const a = await activeAccount();
      const { token } = await session(a);
      await expect(createAccount(owner, a.email, null)).rejects.toThrow(/already used/);
      await expect(unlockAccount(owner, a.email)).rejects.toThrow(/not locked/);
      await expect(resetAccount(owner, "khong-co@example.com")).rejects.toThrow(/no support account/);
      const reset = await resetAccount(owner, a.email);
      expect(await adminSession(token, db)).toBeNull();
      expect(await startSetup(reset.token, "x", { db, keys })).not.toBeNull();
      await disableAccount(owner, a.email);
      await expect(disableAccount(owner, a.email)).rejects.toThrow(/disabled already/);
      await expect(resetAccount(owner, a.email)).rejects.toThrow(/disabled/);
      expect(await startSetup(reset.token, "x", { db, keys })).toBeNull();
      const listed = await listAccounts(owner);
      expect(listed.map((r) => [r.email, r.status])).toEqual([[a.email, "disabled"]]);
      expect(listed[0]!.support_code).toBe("HT-01");
    });

    it("checks the databases only with the support role's own login", async () => {
      await expect(checkOtherDatabases(env.DATABASE_OWNER_URL!)).rejects.toThrow(/iem_support/);
    });

    it("tries every other database of the server with the support login", async () => {
      const checks = await checkOtherDatabases(env.DATABASE_SUPPORT_URL!);
      expect(checks.map((c) => c.database)).toContain("postgres");
      expect(checks.map((c) => c.database)).not.toContain(new URL(env.DATABASE_SUPPORT_URL!).pathname.slice(1));
      for (const c of checks) expect(["open", "refused"]).toContain(c.result);
    });
  });
});
