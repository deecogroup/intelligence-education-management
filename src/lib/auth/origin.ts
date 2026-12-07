// Cross-site request check for mutating Route Handlers (0004 §7). Server Actions get the same
// check from Next.js. Center subdomains are one "site" for browsers, so SameSite cookies do
// not separate centers: the Origin must be this exact host.

/**
 * False when the request was sent by a page of another origin: an `Origin` header whose host
 * differs from the request's `Host`, an `Origin` of `null`, or a browser-reported
 * `Sec-Fetch-Site` of `cross-site` or `same-site` (another subdomain). Requests without either
 * header (non-browser clients, which cannot carry a victim's cookies) pass.
 */
export function isSameOriginRequest(headers: Pick<Headers, "get">): boolean {
  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite === "cross-site" || fetchSite === "same-site") return false;
  const origin = headers.get("origin");
  if (origin === null) return true;
  const host = headers.get("host");
  if (!host) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return url.host.toLowerCase() === host.trim().toLowerCase();
  } catch {
    return false;
  }
}
