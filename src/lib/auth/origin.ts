// Cross-site request check for mutating Route Handlers and the public auth Server Actions
// (0004 §7, 0007). Other Server Actions get a similar check from Next.js. Center subdomains are one "site" for browsers, so SameSite cookies do
// not separate centers: the Origin must be this exact host.
import { env } from "@/lib/env";

/**
 * Same-origin refusals (403 `auth.forbidden`) are intentionally NOT written to the audit log
 * (issue #62): they come from other sites' pages or scripts, not from a signed-in user's
 * permissions, can be triggered by anyone without a session, and would let a third party fill
 * the log. Only permission denials (ForbiddenError, `permission.denied`) are audited.
 *
 * True only when the request carries an `Origin` header naming exactly this host (issue #255,
 * ADR 0007 "Security around the edges"). False for:
 * - no `Origin` at all. Browsers send `Origin` on every POST, PUT, PATCH and DELETE (Fetch
 *   standard), so a mutating request without one is not from our pages; the callers that have
 *   no browser (webhooks, a future public API) must not use this check and are listed instead
 *   in NON_BROWSER_MUTATING_ROUTES (src/app/entry-points.test.ts) with what protects them.
 *   A `Sec-Fetch-Site` header alone never stands in for `Origin`.
 * - an `Origin` whose host differs from the request's host, an `Origin` of `null`, or one that
 *   is not an http(s) URL;
 * - a browser-reported `Sec-Fetch-Site` of `cross-site` or `same-site` (another subdomain).
 *
 * Which host the Origin must match:
 * - Always `Host`: the center is resolved from `Host` (proxy.ts, getCurrentSite), so an Origin
 *   of another host is never accepted for this center.
 * - With a trusted reverse proxy (`trustedProxyHops` > 0) and an `X-Forwarded-Host` header,
 *   also its first entry (the host the browser asked for, as Next.js reads it). Without a
 *   trusted proxy the header is ignored: nobody we trust wrote it.
 *
 * Next.js's own Server Action check accepts an Origin matching either `X-Forwarded-Host` or
 * `Host`. Browsers cannot add `X-Forwarded-Host` to a cross-origin request without a CORS
 * preflight, so that is safe for browsers; this check is the stricter of the two (both must
 * match), and the two agree whenever the proxy keeps `Host`, as ours do.
 */
export function isSameOriginRequest(
  headers: Pick<Headers, "get">,
  trustedProxyHops: number = env().TRUSTED_PROXY_HOPS,
): boolean {
  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite === "cross-site" || fetchSite === "same-site") return false;
  const origin = headers.get("origin");
  if (origin === null) return false;
  const host = headers.get("host")?.trim().toLowerCase();
  if (!host) return false;
  let originHost: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    originHost = url.host.toLowerCase();
  } catch {
    return false;
  }
  if (originHost !== host) return false;
  if (trustedProxyHops > 0) {
    const forwarded = headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
    if (forwarded && forwarded !== originHost) return false;
  }
  return true;
}
