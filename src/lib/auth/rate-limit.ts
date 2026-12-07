// Sign-in rate limiting (0004 §4), decision part. Pure: the counts come from login_attempt.

export type RateLimits = {
  maxFailuresPerIp: number;
  maxFailuresPerEmail: number;
  windowMs: number;
};

export type FailureCounts = {
  /** Failures from this IP in this center within the window; null when the IP is unknown. */
  ip: number | null;
  /** Failures for this email (HMAC) in this center within the window. */
  email: number;
};

/**
 * Limited once the failures already recorded reach the limit: with 5, the sixth attempt in
 * 15 minutes is refused, whether its password is right or not. Refused attempts are not
 * counted (see countRecentFailures), so the block ends 15 minutes after the last real
 * failure; there is no permanent lockout. An unknown IP (no trusted proxy) is not counted
 * per IP; the per-email limit still applies.
 */
export function isRateLimited(counts: FailureCounts, limits: RateLimits): boolean {
  if (counts.email >= limits.maxFailuresPerEmail) return true;
  return counts.ip !== null && counts.ip >= limits.maxFailuresPerIp;
}
