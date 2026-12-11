// Sign-in rate limiting (0004 §4), decision part. Pure: the counts come from login_attempt.
import { createHmac } from "node:crypto";
import { isIP } from "node:net";

export type RateLimits = {
  maxFailuresPerIp: number;
  maxFailuresPerEmail: number;
  windowMs: number;
};

export type FailureCounts = {
  /**
   * Failures from this IP bucket (IPv4 address or IPv6 /64, see ipRateLimitBucket) in this
   * center within the window; null when the IP is unknown.
   */
  ip: number | null;
  /**
   * Failures for this email (HMAC) in this center within the window, after the last successful
   * sign-in with that email (a success clears the email's earlier failures, not the IP's).
   */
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

/**
 * The per-IP rate-limit bucket for an address, as a CIDR for Postgres `inet <<=`:
 * an IPv4 address on its own (/32), an IPv6 address by its /64 network. One IPv6 subscriber
 * (a home, a phone) usually gets a whole /64, so counting single IPv6 addresses would let one
 * client rotate through 2^64 addresses. IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) stay on
 * their own (/128): their /64 would hold every IPv4 address. Null when the IP is unknown or
 * not an address.
 */
export function ipRateLimitBucket(ip: string | null): string | null {
  if (ip === null) return null;
  const family = isIP(ip);
  if (family === 4) return `${ip}/32`;
  if (family !== 6) return null;
  const groups = expandIpv6(ip);
  if (groups === null) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    // One canonical spelling whatever the input ("::FFFF:A00:1", "0:0:0:0:0:ffff:10.0.0.1"), so
    // the bucket is always a valid CIDR for Postgres and one client has one bucket.
    const v4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".");
    return `::ffff:${v4}/128`;
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}

/** The eight 16-bit groups of a valid IPv6 address (with "::" and an IPv4 tail expanded). */
function expandIpv6(ip: string): number[] | null {
  let v = ip.toLowerCase();
  const tail: number[] = [];
  const lastColon = v.lastIndexOf(":");
  if (v.slice(lastColon + 1).includes(".")) {
    const octets = v
      .slice(lastColon + 1)
      .split(".")
      .map(Number);
    if (octets.length !== 4) return null;
    tail.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
    v = v.slice(0, lastColon + 1) + "0:0";
  }
  const parse = (s: string) => (s === "" ? [] : s.split(":").map((g) => parseInt(g, 16)));
  const halves = v.split("::");
  let groups: number[];
  if (halves.length === 2) {
    const head = parse(halves[0]);
    const rest = parse(halves[1]);
    groups = [...head, ...Array(8 - head.length - rest.length).fill(0), ...rest];
  } else {
    groups = parse(v);
  }
  if (tail.length) groups.splice(6, 2, ...tail);
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * The counter key of one client IP for the signed-out limits across centers (#361, ADR 0017):
 * HMAC-SHA256 (32 bytes) of the bucket exactly as ipRateLimitBucket() spells it, with the
 * AUTH_EMAIL_HMAC_KEY. No IP address is stored; the table holds this digest only.
 */
export function signedOutIpKey(bucket: string, key: string): Buffer {
  return createHmac("sha256", key).update("iem:signed-out-ip:" + bucket, "utf8").digest();
}
