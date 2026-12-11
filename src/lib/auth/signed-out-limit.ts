import "server-only";
import { sql } from "drizzle-orm";
import { anonymousContext, withTenant, type SignedOutEndpoint } from "@/db";
import { env } from "@/lib/env";
import { ipRateLimitBucket, signedOutIpKey } from "./rate-limit";

// Per-IP limits on the signed-out endpoints across every center (issue #361 AC1, ADR 0017). The
// counters live in a platform table behind app_signed_out_ip_hit (migration 0124); this file only
// derives the key and calls it. Each endpoint keeps its own per-center limits as well. Never log
// the IP, the bucket or the key.

type DbOption = Parameters<typeof withTenant>[2];

export type SignedOutIpLimit = { max: number; windowMinutes: number };
export type SignedOutIpLimits = { enabled: boolean; endpoints: Record<SignedOutEndpoint, SignedOutIpLimit> };

/** The limits from the environment (defaults: docs/decisions/defaults.md row 284). */
export function signedOutIpLimitsFromEnv(): SignedOutIpLimits {
  const e = env();
  return {
    enabled: e.SIGNED_OUT_IP_LIMITS === "on",
    endpoints: {
      staff_sign_in: { max: e.SIGNED_OUT_IP_MAX_STAFF_SIGN_IN, windowMinutes: e.SIGNED_OUT_IP_WINDOW_MINUTES_STAFF_SIGN_IN },
      portal_code_request: {
        max: e.SIGNED_OUT_IP_MAX_PORTAL_CODE_REQUEST,
        windowMinutes: e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_CODE_REQUEST,
      },
      portal_code_check: {
        max: e.SIGNED_OUT_IP_MAX_PORTAL_CODE_CHECK,
        windowMinutes: e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_CODE_CHECK,
      },
      portal_link: { max: e.SIGNED_OUT_IP_MAX_PORTAL_LINK, windowMinutes: e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_LINK },
      password_reset_request: {
        max: e.SIGNED_OUT_IP_MAX_PASSWORD_RESET_REQUEST,
        windowMinutes: e.SIGNED_OUT_IP_WINDOW_MINUTES_PASSWORD_RESET_REQUEST,
      },
    },
  };
}

/**
 * true = go on. Counts one request of this client IP for `endpoint` across every center, in its own
 * short transaction (anonymous context of `tenantId`), committed before the caller's work. true
 * without a query when the limits are off or the IP is unknown. A refused request is not counted.
 * Errors propagate to the caller's existing error handling.
 */
export async function admitSignedOutRequest(
  input: { tenantId: string; endpoint: SignedOutEndpoint; ip: string | null },
  options: { db?: DbOption; limits?: SignedOutIpLimits; hmacKey?: string } = {},
): Promise<boolean> {
  const limits = options.limits ?? signedOutIpLimitsFromEnv();
  if (!limits.enabled) return true;
  const bucket = ipRateLimitBucket(input.ip);
  if (bucket === null) return true;
  const { max, windowMinutes } = limits.endpoints[input.endpoint];
  const key = signedOutIpKey(bucket, options.hmacKey ?? env().AUTH_EMAIL_HMAC_KEY);
  const [row] = (await withTenant(
    anonymousContext(input.tenantId),
    (tx) =>
      tx.execute(
        sql`select app_signed_out_ip_hit(${input.endpoint}, ${key}, ${max}::int, ${windowMinutes * 60}::int) as admitted`,
      ),
    options.db,
  )) as unknown as { admitted: boolean }[];
  return row?.admitted === true;
}
