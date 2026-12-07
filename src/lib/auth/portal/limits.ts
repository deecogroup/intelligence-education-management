// Send limits for portal codes (ADR 0010 §2). Pure: the counts come from one_time_code.

export type SendLimits = {
  maxPerPhone: number;
  maxPerIp: number;
  windowMs: number;
  maxPerPhonePerDay: number;
  /** Failed code checks per IP bucket per window (#64). */
  maxCheckFailuresPerIp: number;
};

export type SendCounts = {
  /** Codes requested for this phone in the window. */
  phone: number;
  /** Codes requested for this phone in the last 24 hours. */
  phoneDay: number;
  /** Codes requested from this IP bucket in the window; null when the IP is unknown. */
  ip: number | null;
};

/** Limited once a count has reached its limit: with 3, the fourth request is refused. */
export function isOverSendLimit(counts: SendCounts, limits: SendLimits): boolean {
  if (counts.phone >= limits.maxPerPhone) return true;
  if (counts.phoneDay >= limits.maxPerPhonePerDay) return true;
  return counts.ip !== null && counts.ip >= limits.maxPerIp;
}

/** Limited once the failed checks from this IP bucket in the window reach the limit. */
export function isOverCheckLimit(failures: number, limits: SendLimits): boolean {
  return failures >= limits.maxCheckFailuresPerIp;
}
