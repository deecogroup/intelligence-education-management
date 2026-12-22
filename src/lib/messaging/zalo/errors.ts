// Zalo's error codes mapped to the queue's results (ADR 0020 §6). ALL OF THIS IS UNVERIFIED: the
// codes are from memory and must be checked against developers.zalo.me before the first live
// message. Zalo answers errors with HTTP 200 and a non-zero `error` in the body. Unknown codes are
// retried rather than given up on. Only the number is ever logged, never Zalo's text.
import type { QueueChannelError } from "../queue/channels";

export type ZnsOutcome =
  | { kind: "token_expired" }
  | { kind: "error"; error: QueueChannelError; /** The platform should be told (balance or quota). */ alert?: "channel_balance" };

const REJECTED = new Set([-109, -111, -112, -113, -117, -131, -132, -114, -118, -119, -139, -141, -133]);
const BALANCE = new Set([-115, -144, -147]);
const APP_NOT_PERMITTED = new Set([-101, -102, -103, -104, -105, -120, -125, -135, -138]);

export function mapZnsError(code: number): ZnsOutcome {
  if (code === -124) return { kind: "token_expired" };
  if (code === -108) return { kind: "error", error: "invalid_phone" };
  if (REJECTED.has(code)) return { kind: "error", error: "rejected" };
  if (BALANCE.has(code)) return { kind: "error", error: "rejected", alert: "channel_balance" };
  if (APP_NOT_PERMITTED.has(code)) return { kind: "error", error: "channel_auth_failed" };
  // -100, rate limits and anything else: temporary or unknown.
  return { kind: "error", error: "send_failed" };
}

/**
 * Codes of the token endpoint that mean the refresh token itself is refused (UNVERIFIED). Any other
 * refusal (wrong app id or secret) leaves the login `active`: it is a platform fault and must not
 * disconnect every center.
 */
export const REFRESH_TOKEN_REFUSED_CODES: ReadonlySet<number> = new Set([-14014]);
export const REFRESH_TOKEN_REFUSED_NAMES: ReadonlySet<string> = new Set(["invalid_grant"]);
