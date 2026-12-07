import { PORTAL_CODE_TTL_MINUTES } from "../config";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// Portal one-time codes (ADR 0010 §2): 6 digits, only an HMAC is stored.

/** How long a code is valid (0004 §8). The SMS text says "5 phút": change both together. */
export const CODE_TTL_MS = PORTAL_CODE_TTL_MINUTES * 60 * 1000;
/** Guesses allowed per code (0004 §8). */
export const MAX_CODE_ATTEMPTS = 5;

/** Six digits, leading zeros kept. */
export function generateCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** hex(HMAC-SHA256(key, "otp1|tenant|phone|code")): what `one_time_code.code_hash` stores. */
export function hashCode(key: string, input: { tenantId: string; phone: string; code: string }): string {
  return createHmac("sha256", key).update(`otp1|${input.tenantId}|${input.phone}|${input.code}`, "utf8").digest("hex");
}

/** 32 random bytes as hex: the stored hash for a number that gets no code. No code matches it. */
export function unusableCodeHash(): string {
  return randomBytes(32).toString("hex");
}

/** Constant-time comparison of a stored hash with the hash of the code typed. */
export function codeMatches(storedHash: string, candidateHash: string): boolean {
  const a = Buffer.from(storedHash, "hex");
  const b = Buffer.from(candidateHash, "hex");
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}
