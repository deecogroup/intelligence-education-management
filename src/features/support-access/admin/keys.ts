// The digests and the cipher of the support sign-in (ADR 0027 §3, §9). Keys come from the environment
// of the admin instance alone; nothing here is logged.
import { createHmac } from "node:crypto";
import { ipRateLimitBucket } from "@/lib/auth/rate-limit";
import { createTotpSecretCipher, type TotpSecretCipher } from "@/lib/auth/admin/totp-secret";
import { createCredentialCipher } from "@/lib/messaging/credentials/cipher";
import { env } from "@/lib/env";

export type AdminKeys = { hmacKey: string; totpKey: string; previousTotpKey?: string };

export function adminKeys(): AdminKeys {
  const e = env();
  if (!e.ADMIN_HMAC_KEY || !e.ADMIN_TOTP_KEY) throw new Error("ADMIN_HMAC_KEY and ADMIN_TOTP_KEY are required on the admin host");
  return { hmacKey: e.ADMIN_HMAC_KEY, totpKey: e.ADMIN_TOTP_KEY, previousTotpKey: e.ADMIN_TOTP_KEY_PREVIOUS };
}

/**
 * The form an account is stored and looked up in (lower(btrim(email)) in the database). The digest is made
 * from the same text that is passed to the database, so two spellings of one email share their attempts.
 */
export function normalizeAdminEmail(email: string): string {
  return email.trim().toLowerCase();
}

const hmac = (key: string, text: string) => createHmac("sha256", key).update(text, "utf8").digest();

export function adminEmailHmac(email: string, key: string): Buffer {
  return hmac(key, "iem:admin-email:" + normalizeAdminEmail(email));
}

/** An unknown address (no trusted proxy, which only development and test allow) shares one bucket. */
export function adminIpKey(ip: string | null, key: string): Buffer {
  return hmac(key, "iem:admin-ip:" + (ipRateLimitBucket(ip) ?? "unknown"));
}

export function totpCipher(keys: AdminKeys): TotpSecretCipher {
  return createTotpSecretCipher(keys.totpKey, keys.previousTotpKey);
}

/**
 * The new second-factor secret while setup is unfinished: encrypted into a form field, bound to the setup
 * link (its hash is the authenticated data, so it opens for no other link) and expiring with it.
 */
export function sealSetupSecret(secretBase32: string, tokenHash: string, expiresAt: Date, keys: AdminKeys): string {
  const cipher = createCredentialCipher(keys.totpKey, keys.previousTotpKey, "ADMIN_TOTP_KEY");
  return cipher.encrypt(JSON.stringify({ s: secretBase32, e: expiresAt.getTime() }), `admin-setup:${tokenHash}`);
}

/** Null for anything that was not sealed for this link, or has expired. */
export function openSetupSecret(sealed: string, tokenHash: string, keys: AdminKeys, now = new Date()): string | null {
  const cipher = createCredentialCipher(keys.totpKey, keys.previousTotpKey, "ADMIN_TOTP_KEY");
  try {
    const value = JSON.parse(cipher.decrypt(sealed, `admin-setup:${tokenHash}`)) as { s: string; e: number };
    return value.e > now.getTime() ? value.s : null;
  } catch {
    return null;
  }
}
