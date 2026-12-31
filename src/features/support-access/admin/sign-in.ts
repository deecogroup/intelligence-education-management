// Support sign-in: email, password and code in one step (ADR 0027 §3).
//
// The attempt is counted and committed by app_admin_sign_in_begin BEFORE anything is checked, and
// app_admin_sign_in_finish runs in a second transaction: an aborted request cannot take it back. Every
// failure gives the same answer and does the same work: an unknown email and an account that cannot
// sign in are checked against a dummy hash and a dummy code. The cause goes to platform_admin_event
// only. Nothing here logs the email, the password or the code.
import { adminSignInBegin, adminSignInFinish } from "@/db/support";
import type { Db } from "@/db";
import { verifyPassword } from "@/lib/auth/password";
import { EMAIL_MAX_LENGTH, PASSWORD_MAX_LENGTH } from "@/lib/auth/config";
import { generateTotpSecret, verifyTotp } from "@/lib/auth/admin/totp";
import { generateSessionToken, hashSessionToken } from "@/lib/auth/token";
import { adminEmailHmac, adminIpKey, adminKeys, normalizeAdminEmail, totpCipher, type AdminKeys } from "./keys";

export type AdminSignInInput = { email: string; password: string; code: string; ip: string | null };
export type AdminSignInResult = { outcome: "ok"; token: string } | { outcome: "refused" } | { outcome: "too_many_attempts" };

const DUMMY_ADMIN_ID = "00000000-0000-4000-8000-000000000000";

/** A dummy secret sealed once per key: decrypting it costs what decrypting a real one costs. */
const dummies = new Map<string, string>();
function dummySecret(keys: AdminKeys): string {
  let sealed = dummies.get(keys.totpKey);
  if (!sealed) dummies.set(keys.totpKey, (sealed = totpCipher(keys).encrypt(generateTotpSecret(), DUMMY_ADMIN_ID)));
  return sealed;
}

/** Six digits, with the spaces authenticator apps show taken out. */
export const readCode = (code: string) => code.replace(/\s+/g, "");

/** Null for a wrong or changed ADMIN_TOTP_KEY: the operator has to know, the caller gets the general answer. */
export function openSecret(keys: AdminKeys, sealed: string, adminId: string): Buffer | null {
  try {
    return totpCipher(keys).decrypt(sealed, adminId);
  } catch {
    console.error("[support-access] a second-factor secret could not be decrypted; check ADMIN_TOTP_KEY");
    return null;
  }
}

export async function signInAdmin(
  input: AdminSignInInput,
  options: { db?: Db; keys?: AdminKeys; now?: Date } = {},
): Promise<AdminSignInResult> {
  const keys = options.keys ?? adminKeys();
  // Cut before it reaches the database; no account is longer, so the answer is the same.
  const email = normalizeAdminEmail(input.email).replaceAll("\u0000", "").slice(0, EMAIL_MAX_LENGTH + 1);

  const begin = await adminSignInBegin(
    { email, emailHmac: adminEmailHmac(email, keys.hmacKey), ipKey: adminIpKey(input.ip, keys.hmacKey) },
    options.db,
  );
  if (begin.outcome === "too_many_attempts") return { outcome: "too_many_attempts" };

  const known = begin.admin_id !== null && begin.password_hash !== null && begin.totp_secret !== null;
  // A password over the limit is never hashed (the limit guards the work), so it is checked as unknown.
  const tooLong = input.password.length > PASSWORD_MAX_LENGTH * 2;
  const password = await verifyPassword(known && !tooLong ? begin.password_hash : null, tooLong ? "" : input.password);

  const secret = openSecret(keys, known ? begin.totp_secret! : dummySecret(keys), known ? begin.admin_id! : DUMMY_ADMIN_ID);
  const step = secret ? verifyTotp(secret, readCode(input.code), { now: options.now }) : null;

  const verified = known && password.ok && step !== null;
  const token = generateSessionToken();
  const outcome = await adminSignInFinish(
    { attemptId: begin.attempt_id, verified, step: verified ? step : null, tokenHash: hashSessionToken(token) },
    options.db,
  );
  return outcome === "ok" ? { outcome: "ok", token } : { outcome: "refused" };
}
