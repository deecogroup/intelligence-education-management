// First-time setup of a support account from the operator's one-time link (ADR 0027 §2, §3): the person
// sets a password and registers the second factor; the account becomes active only with a first correct
// code. A link that is unknown, used or expired gives one answer. Nothing here logs the token, the
// password, the secret or a code.
import { adminSetupCheck, adminSetupComplete } from "@/db/support";
import type { Db } from "@/db";
import { base32Decode, base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from "@/lib/auth/admin/totp";
import { hashPassword } from "@/lib/auth/password";
import { hashSessionToken, isWellFormedToken } from "@/lib/auth/token";
import { adminKeys, openSetupSecret, sealSetupSecret, totpCipher, type AdminKeys } from "./keys";
import { readCode } from "./sign-in";

export const ADMIN_PASSWORD_MIN_LENGTH = 14;
export const ADMIN_PASSWORD_MAX_LENGTH = 128;

export function isAcceptableAdminPassword(password: string): boolean {
  const length = [...password].length;
  return length >= ADMIN_PASSWORD_MIN_LENGTH && length <= ADMIN_PASSWORD_MAX_LENGTH;
}

type Options = { db?: Db; keys?: AdminKeys; now?: Date };

/** What the page shows: the key to type into the authenticator app, its link, and the sealed form field. */
export type SetupSecret = { secretText: string; uri: string; sealed: string };

async function checkLink(token: string, options: Options) {
  if (!isWellFormedToken(token)) return null;
  const tokenHash = hashSessionToken(token);
  const row = await adminSetupCheck(tokenHash, options.db);
  return row.outcome === "ok" ? { tokenHash, adminId: row.admin_id, email: row.email, expiresAt: row.expires_at } : null;
}

/** A new secret for a live link, or null. `issuer` is the name the authenticator app shows. */
export async function startSetup(token: string, issuer: string, options: Options = {}): Promise<SetupSecret | null> {
  const link = await checkLink(token, options);
  if (!link) return null;
  const secret = generateTotpSecret();
  const sealed = sealSetupSecret(base32Encode(secret), link.tokenHash, link.expiresAt, options.keys ?? adminKeys());
  return describeSecret(secret, link.email, issuer, sealed);
}

function describeSecret(secret: Uint8Array, email: string, issuer: string, sealed: string): SetupSecret {
  return { secretText: (base32Encode(secret).match(/.{1,4}/g) ?? []).join(" "), uri: otpauthUri(secret, email, issuer), sealed };
}

export type SetupResult =
  | { outcome: "ok" }
  | { outcome: "expired" }
  /** `secret` is the one already shown, so the person does not have to add a new key. */
  | { outcome: "password" | "code"; secret: SetupSecret };

export async function completeSetup(
  input: { token: string; sealed: string; password: string; code: string },
  issuer: string,
  options: Options = {},
): Promise<SetupResult> {
  const keys = options.keys ?? adminKeys();
  const link = await checkLink(input.token, options);
  if (!link) return { outcome: "expired" };
  const secretText = openSetupSecret(input.sealed, link.tokenHash, keys, options.now);
  if (secretText === null) return { outcome: "expired" };
  const secret = base32Decode(secretText);
  const shown = describeSecret(secret, link.email, issuer, input.sealed);
  if (!isAcceptableAdminPassword(input.password)) return { outcome: "password", secret: shown };
  const step = verifyTotp(secret, readCode(input.code), { now: options.now });
  if (step === null) return { outcome: "code", secret: shown };
  const outcome = await adminSetupComplete(
    {
      tokenHash: link.tokenHash,
      passwordHash: await hashPassword(input.password),
      totpSecretEncrypted: totpCipher(keys).encrypt(secret, link.adminId),
      step,
    },
    options.db,
  );
  return { outcome: outcome === "ok" ? "ok" : "expired" };
}
