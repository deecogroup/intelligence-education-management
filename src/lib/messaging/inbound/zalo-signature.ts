// The signature of a Zalo webhook event (ADR 0027 §2 and §8). The rule is from memory and *unverified*: check it
// against developers.zalo.me before the webhook is switched on in production. A wrong rule fails closed (401).
import { createHash, timingSafeEqual } from "node:crypto";

export const ZALO_SIGNATURE_HEADER = "x-zevent-signature";

/** `mac=<sha256 hex of appId + rawBody + timestamp + secret>`, over the raw bytes, compared in constant time. */
export function verifyZaloSignature(input: {
  appId: string;
  secret: string;
  rawBody: Uint8Array | string;
  /** The body's own `timestamp` field, as a string. */
  timestamp: string;
  /** The value of the X-ZEvent-Signature header. */
  header: string | null | undefined;
}): boolean {
  const given = /^mac=([0-9a-fA-F]{64})$/.exec(input.header?.trim() ?? "");
  if (!given || !input.secret) return false;
  const expected = createHash("sha256").update(input.appId).update(input.rawBody).update(input.timestamp).update(input.secret).digest();
  return timingSafeEqual(Buffer.from(given[1], "hex"), expected);
}
