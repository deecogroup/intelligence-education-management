import { isIP } from "node:net";
import { env } from "@/lib/env";

/**
 * The client's IP address, as seen by the first trusted proxy (0004-auth §4).
 *
 * Each reverse proxy in front of the app appends the address it received the connection
 * from to `X-Forwarded-For`. Anything to the left of what our own proxies wrote was sent by
 * the client and can be forged, so we count `hops` entries from the right:
 *
 *   hops = 1, header "203.0.113.9, 198.51.100.7" -> "198.51.100.7" (written by our proxy)
 *   hops = 2, header "203.0.113.9, 198.51.100.7" -> "203.0.113.9"
 *
 * Returns null (IP unknown) when no proxy is trusted (`hops` = 0, local development; Next.js
 * route handlers do not expose the socket address), when the header has fewer entries than
 * there are trusted proxies (a misconfiguration: refuse to guess), or when the entry is not a
 * valid IPv4/IPv6 address. Ports and IPv6 brackets are stripped. Multiple header lines are
 * treated as one comma-separated list, as RFC 9110 allows.
 */
export function clientIpFromHeaders(
  headers: Pick<Headers, "get">,
  hops: number = env().TRUSTED_PROXY_HOPS,
): string | null {
  if (!Number.isInteger(hops) || hops <= 0) return null;
  const raw = headers.get("x-forwarded-for");
  if (!raw) return null;
  const entries = raw.split(",").map((e) => e.trim());
  if (entries.length < hops) return null;
  return normalizeIp(entries[entries.length - hops]);
}

/**
 * A bare IPv4 or IPv6 address, or null. Accepts "1.2.3.4:5678" and "[2001:db8::1]:443".
 * An IPv6 zone id ("fe80::1%eth0", "[fe80::1%25eth0]:443") is removed: it names an interface
 * on the proxy's host, is not part of the address and can hold arbitrary text.
 */
export function normalizeIp(value: string | null | undefined): string | null {
  if (!value) return null;
  let v = value.trim();
  if (v.length > 128) return null;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) v = bracketed[1];
  else if (/^[\d.]+:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(":"));
  if (v.includes(":")) {
    const zone = v.indexOf("%");
    if (zone !== -1) v = v.slice(0, zone);
  }
  if (v.length > 45 || isIP(v) === 0) return null;
  return v.toLowerCase();
}

let warnedIpUnknown = false;

/**
 * Logs once per process when a production server records no client IP (TRUSTED_PROXY_HOPS=0):
 * the per-IP sign-in limit is then off and only the per-email limit applies. Called on the
 * first sign-in. Returns whether it warned (tests).
 */
export function warnOnceIfClientIpUnknown(
  e: { NODE_ENV?: string; TRUSTED_PROXY_HOPS: number },
  log: (message: string) => void = console.warn,
): boolean {
  if (warnedIpUnknown || e.NODE_ENV !== "production" || e.TRUSTED_PROXY_HOPS > 0) return false;
  warnedIpUnknown = true;
  log(
    "TRUSTED_PROXY_HOPS=0: client IP addresses are not recorded, so the per-IP sign-in rate limit is off " +
      "(per-email and per-phone limits still apply). Set it to the number of reverse proxies in front of the app.",
  );
  return true;
}

/** Tests only: forget that the warning was logged. */
export function resetClientIpWarningForTests(): void {
  warnedIpUnknown = false;
}
