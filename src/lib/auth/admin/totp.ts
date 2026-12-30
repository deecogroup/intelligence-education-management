// Second factor of the platform admin login (ADR 0027 §3): TOTP, RFC 6238 with HMAC-SHA-1,
// 6 digits, 30-second steps, at most one step of clock drift either way. Nothing calls this yet.
// Secrets and codes are never logged.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DRIFT_STEPS = 1;
/** 160 bits, the key length of HMAC-SHA-1 (RFC 4226 §4). */
const SECRET_BYTES = 20;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(): Buffer {
  return randomBytes(SECRET_BYTES);
}

/** RFC 4648 base32 without padding, the form authenticator apps take. */
export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Reads what base32Encode wrote. The error never carries the value. */
export function base32Decode(text: string): Buffer {
  const out: number[] = [];
  let value = 0;
  let bits = 0;
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("not a base32 value");
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

export function totpStep(now: Date): number {
  return Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS);
}

/** The code of one time step (HOTP of RFC 4226 over the step number). */
export function totpCode(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const number = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS;
  return String(number).padStart(TOTP_DIGITS, "0");
}

/**
 * The time step the code belongs to, or null. Only steps later than `lastStep` count, so a code is
 * accepted once. The caller must still store the step with an update that only lets it increase
 * (ADR 0027 §3): two requests can pass here with the same code.
 */
export function verifyTotp(secret: Uint8Array, code: string, options: { now?: Date; lastStep?: number | null } = {}): number | null {
  if (!new RegExp(`^[0-9]{${TOTP_DIGITS}}$`).test(code)) return null;
  const given = Buffer.from(code);
  const current = totpStep(options.now ?? new Date());
  let found: number | null = null;
  // Every step is computed and compared, so the time taken does not tell which one matched.
  for (let step = current - TOTP_DRIFT_STEPS; step <= current + TOTP_DRIFT_STEPS; step++) {
    const matches = timingSafeEqual(given, Buffer.from(totpCode(secret, step)));
    if (matches && step > (options.lastStep ?? -1) && found === null) found = step;
  }
  return found;
}

/** The `otpauth://` link an authenticator app registers from (shown as text; no QR code). */
export function otpauthUri(secret: Uint8Array, account: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const query = [
    `secret=${base32Encode(secret)}`,
    `issuer=${encodeURIComponent(issuer)}`,
    "algorithm=SHA1",
    `digits=${TOTP_DIGITS}`,
    `period=${TOTP_STEP_SECONDS}`,
  ].join("&");
  return `otpauth://totp/${label}?${query}`;
}
