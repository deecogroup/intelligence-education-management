import { createHmac } from "node:crypto";

/** Emails are stored trimmed and lowercased (CHECK app_user_email_lower_check). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * HMAC-SHA256 of the normalised email (0004 §4): `login_attempt` counts failures per email
 * without storing it. 32 bytes, as the column's CHECK requires.
 */
export function emailHmac(email: string, key: string): Buffer {
  return createHmac("sha256", key).update(normalizeEmail(email), "utf8").digest();
}
