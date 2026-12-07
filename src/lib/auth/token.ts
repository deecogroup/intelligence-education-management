import { createHash, randomBytes } from "node:crypto";

// Session tokens (0004 §1): 32 random bytes, base64url in the cookie; only sha256 is stored.

/** 32 random bytes as base64url without padding: always 43 characters. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** True when the cookie value has the shape of one of our tokens. Anything else is ignored. */
export function isWellFormedToken(token: string | null | undefined): token is string {
  return typeof token === "string" && TOKEN_FORMAT.test(token);
}

/**
 * sha256(token) as 64 lowercase hex characters, the session's primary key (CHECK
 * session_token_hash_check). The token itself is never stored.
 */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
