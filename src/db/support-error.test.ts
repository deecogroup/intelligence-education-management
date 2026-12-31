// A failed call on the support login must not carry its parameters into the server log (ADR 0027 §11).
import { inspect } from "node:util";
import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "./client";
import {
  adminSessionTouch, adminSetupCheck, adminSetupComplete, adminSignInBegin, adminSignInFinish, adminSignOutSession, adminStepUpBegin,
} from "./support";
import { SupportDbError } from "./support-error";
import { withTenant } from "./tenant";

vi.mock("@/lib/env", () => ({ env: () => ({}) }));

const SECRETS = {
  tokenHash: "a1".repeat(32),
  sessionHash: "b2".repeat(32),
  passwordHash: "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g",
  secret: "v1.fake-sealed-second-factor",
  email: "ho-tro-bi-mat@example.com",
};

/** What Drizzle throws over postgres.js: parameters in the message, on the error and on its cause. */
function driverError(code = "57014") {
  const values = Object.values(SECRETS);
  const cause = Object.assign(new Error(`canceling statement near ${values.join(" ")}`), { name: "PostgresError", code, detail: values.join(" ") });
  Object.defineProperties(cause, { query: { value: "select $1" }, parameters: { value: values } });
  return new DrizzleQueryError(`select ${values.join(" ")}`, values, cause);
}

/** A database whose statement number `failAt` (from 1) fails. */
function failingDb(failAt: number, error: unknown = driverError()): Db {
  let n = 0;
  const execute = async () => {
    if (++n >= failAt) throw error;
    return [];
  };
  return { transaction: async (fn: (tx: unknown) => unknown) => fn({ execute }) } as unknown as Db;
}

/** Everything a log could print of the error, hidden and nested properties included. */
const everything = (e: Error) => `${String(e)}\n${e.stack}\n${JSON.stringify(e)}\n${inspect(e, { showHidden: true, depth: Infinity })}`;

async function expectClean(call: Promise<unknown>, fn: string, code = "57014") {
  const error = await call.then(() => null, (e: Error) => e);
  expect(error).toBeInstanceOf(SupportDbError);
  expect(error).toMatchObject({ fn, code, message: `support database call ${fn} failed (${code})` });
  expect(error!.cause).toBeUndefined();
  for (const value of Object.values(SECRETS)) expect(everything(error!)).not.toContain(value);
}

const { tokenHash, sessionHash, passwordHash, secret, email } = SECRETS;
const calls: [string, (db: Db) => Promise<unknown>, number][] = [
  ["app_admin_setup_check", (db) => adminSetupCheck(tokenHash, db), 2],
  ["app_admin_setup_complete", (db) => adminSetupComplete({ tokenHash, passwordHash, totpSecretEncrypted: secret, step: 1 }, db), 2],
  ["app_admin_sign_in_begin", (db) => adminSignInBegin({ email, emailHmac: Buffer.alloc(32), ipKey: Buffer.alloc(32) }, db), 2],
  ["app_admin_sign_in_finish", (db) => adminSignInFinish({ attemptId: null, verified: false, step: null, tokenHash }, db), 2],
  ["app_admin_session_touch", (db) => adminSessionTouch(sessionHash, db), 3],
  ["app_admin_sign_out", (db) => adminSignOutSession(sessionHash, db), 3],
  ["app_admin_step_up_begin", (db) => adminStepUpBegin(sessionHash, Buffer.alloc(32), db), 3],
];

describe("errors of the support login", () => {
  it("the fake error does carry the inputs", () => {
    for (const value of Object.values(SECRETS)) expect(everything(driverError())).toContain(value);
  });

  it.each(calls)("%s keeps only its name and the SQLSTATE, whichever statement fails", async (fn, call, statements) => {
    for (let failAt = 1; failAt <= statements; failAt++) await expectClean(call(failingDb(failAt)), fn);
  });

  it("also when the transaction itself fails, with the driver's code or none", async () => {
    const broken = (error: unknown) => ({ transaction: async () => Promise.reject(error) }) as unknown as Db;
    const refused = Object.assign(new Error(`connect ${email}`), { code: "ECONNREFUSED" });
    await expectClean(adminSetupCheck(tokenHash, broken(refused)), "app_admin_setup_check", "ECONNREFUSED");
    await expectClean(adminSetupCheck(tokenHash, broken(new Error(email))), "app_admin_setup_check", "unknown");
  });

  const platform = {
    actorType: "platform",
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: null,
    role: null,
    branchIds: [],
    platformAdminId: "00000000-0000-4000-8000-000000000002",
    supportAccessId: "00000000-0000-4000-8000-000000000003",
    supportViewId: "00000000-0000-4000-8000-000000000004",
    adminSessionHash: sessionHash,
  } as unknown as Parameters<typeof withTenant>[0];

  it("withTenant() for a support view does the same, when setting the context and inside fn", async () => {
    for (const failAt of [1, 2, 3]) {
      await expectClean(withTenant(platform, (tx) => tx.execute("select" as never), failingDb(failAt)), "withTenant");
    }
  });

  it("withTenant() lets the application's own errors through", async () => {
    const own = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(withTenant(platform, async () => Promise.reject(own), failingDb(99))).rejects.toBe(own);
  });
});
