// Tenant routing (issue #4). Runs before every page and route handler except build assets and
// /api/health (and /api/health/ready, /api/health/worker, /api/metrics), and fixes the HTTP status before anything streams: with Cache Components a
// notFound() inside a page would be sent with status 200.
//
//   root domain, APEX_PATHS            -> 200: "/" neutral product page, "/design-system"
//   root domain, /sample/* (public/)   -> 200: static sample files the design system shows
//   root domain, any other path        -> 404 (center pages like /login exist only on a center)
//   active center, APEX_ONLY_PATHS     -> 404 (product pages are not center pages)
//   admin host (ADR 0027 §4; only with FEATURE_SUPPORT_ACCESS and ADMIN_HOST on)
//     "/"                              -> 307 to /admin
//     /admin/** without the admin cookie (not sign-in or setup) -> 307 to /admin/sign-in
//     /admin/**                        -> request continues, Cache-Control: no-store, noindex; /admin/setup/<token>
//                                         also Referrer-Policy: no-referrer. requireAdmin() does the real check
//     anything else, /api/** included  -> 404
//   every other host, /admin/**        -> 404
//   any host, /dev/*, not dev or test  -> 404 (dev-only pages, ADR 0009 §4); /dev/zalo-inbound also opens on
//                                         staging and asks for a staff session like /staff (ADR 0028 §7)
//   active center, /zalo (public, ADR 0029) with FEATURE_ZALO_LINKING off -> 404
//   active center, /api/webhooks/zalo  -> 404 (root domain only, signature-protected, ADR 0028 §1)
//   active center, /staff /teacher
//     without a staff session cookie    -> 307 to /login, or 403 if only a portal cookie is set
//                                         (cookie presence only, no DB lookup; requireStaff()
//                                         does the real check, 0004 §6)
//   active center, /portal (not
//     /portal/sign-in) without a portal
//     session cookie                    -> 307 to /portal/sign-in (requirePortal(), ADR 0010),
//                                         or 403 if only a staff cookie is set (#44 AC8)
//   active center, /l/<token> (signed portal link, #79; public, the token is the credential)
//     with a token of the wrong shape   -> 404; otherwise the request continues with
//                                         Referrer-Policy: no-referrer
//   active center, /login/reset/<token> (password reset link, #179; public, the token is the
//     credential)                       -> the request continues with Referrer-Policy: no-referrer
//   active center, /login/invite/<token> (staff invitation link, #77): the same
//   active center, any other path      -> request continues; pages read getCurrentTenant()
//   suspended center (any path)        -> 503, branded "temporarily unavailable" page, no sign-in
//   unknown / closed / reserved /
//   invalid / multi-level / other host -> 404, Vietnamese "not found" page (app/not-found.tsx)
import { NextResponse, type NextRequest } from "next/server";
import {
  isPortalPath,
  portalLinkTokenOf,
  isStaffApiPath,
  isStaffPath,
  LOGIN_PATH,
  PORTAL_HOME,
  PORTAL_SIGN_IN_PATH,
  portalCookieOptions,
  sessionCookieOptions,
  STAFF_HOME,
} from "@/lib/auth/config";
import { adminCookieOptions } from "@/lib/auth/admin/cookie-config";
import { PASSWORD_RESET_ROUTE } from "@/lib/auth/password-reset/contract";
import { STAFF_INVITATION_ROUTE } from "@/lib/auth/staff-invitation/contract";
import { isWellFormedToken } from "@/lib/auth/token";
import { env, isDevLike } from "@/lib/env";
import {
  ADMIN_PATH,
  ADMIN_SETUP_PATH_PREFIX,
  ADMIN_SIGN_IN_PATH,
  APEX_ONLY_PATHS,
  isAdminPath,
  isApexPath,
  isDevOnlyPath,
  isZaloSimulatorPath,
  NOT_FOUND_PATH,
} from "@/lib/tenancy/routes";
import { resolveSite } from "@/lib/tenancy/site";
import { FORBIDDEN_STATUS, renderPortalForbiddenPage, renderStaffOnPortalForbiddenPage } from "@/lib/tenancy/forbidden-page";
import { ZALO_LINK_PATH } from "@/features/zalo-linking/paths";
import { renderUnavailablePage, UNAVAILABLE_STATUS } from "@/lib/tenancy/unavailable-page";

function notFound(request: NextRequest) {
  return NextResponse.rewrite(new URL(NOT_FOUND_PATH, request.url));
}

/**
 * `next-action` is how Next recognises a Server Action, and only on a POST. On any other method
 * it is meaningless, so drop it: a forged header must not make a page render look like an action
 * refresh (page-view audit, issue #314). Returns the request headers to forward, or null.
 */
function withoutStrayActionHeader(request: NextRequest): Headers | null {
  if (request.method === "POST" || !request.headers.has("next-action")) return null;
  const h = new Headers(request.headers);
  h.delete("next-action");
  return h;
}

export async function proxy(request: NextRequest) {
  return proxyRequest(request, withoutStrayActionHeader(request));
}

/** `forward`: the request headers to pass on instead of the original ones, or null. */
async function proxyRequest(request: NextRequest, forward: Headers | null) {
  const next = () => (forward ? NextResponse.next({ request: { headers: forward } }) : NextResponse.next());
  // The raw Host header: the same value server components read through headers().
  const site = await resolveSite(request.headers.get("host"));
  if (site.kind !== "admin" && isAdminPath(request.nextUrl.pathname)) return notFound(request);
  switch (site.kind) {
    case "admin": {
      const path = request.nextUrl.pathname;
      if (path === "/") return NextResponse.redirect(new URL(ADMIN_PATH, request.url));
      if (!isAdminPath(path)) return notFound(request);
      // Cookie presence only, as for /staff; requireAdmin() checks the session in the database.
      const publicPage = path === ADMIN_SIGN_IN_PATH || path.startsWith(ADMIN_SETUP_PATH_PREFIX);
      if (!publicPage && !request.cookies.get(adminCookieOptions(env().AUTH_INSECURE_DEV_COOKIE).name)?.value) {
        return NextResponse.redirect(new URL(ADMIN_SIGN_IN_PATH, request.url));
      }
      const response = next();
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
      // A setup link carries its token in the path: never sent as a Referer.
      if (path.startsWith(ADMIN_SETUP_PATH_PREFIX)) response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    }
    case "apex":
      return isApexPath(request.nextUrl.pathname) ? next() : notFound(request);
    case "not-found":
      return notFound(request);
    case "suspended":
      return new NextResponse(renderUnavailablePage(site.tenant), {
        status: UNAVAILABLE_STATUS,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    case "tenant": {
      const path = request.nextUrl.pathname;
      if (APEX_ONLY_PATHS.has(path)) return notFound(request);
      // The public page of a Zalo link code (ADR 0029) exists only while the switch is on; answered here for a real 404.
      if (path === ZALO_LINK_PATH && env().FEATURE_ZALO_LINKING !== "on") return notFound(request);
      // The Zalo simulator also opens on staging (ADR 0028 §7); it then needs a staff session like /staff.
      const simulator = isZaloSimulatorPath(path);
      if (isDevOnlyPath(path) && !isDevLike(env()) && !(simulator && env().DEPLOY_ENV === "staging")) return notFound(request);
      // A portal link (#79) whose token cannot be one of ours: 404 before anything renders, so the
      // status is right (a notFound() while streaming would be 200) and no query is made.
      const linkToken = portalLinkTokenOf(path);
      if (linkToken !== null && !isWellFormedToken(linkToken)) return notFound(request);
      const insecure = env().AUTH_INSECURE_DEV_COOKIE;
      const has = (name: string) => !!request.cookies.get(name)?.value;
      if ((isStaffPath(path) || simulator) && !has(sessionCookieOptions(insecure).name)) {
        // Signed in to the portal only: staff pages are not theirs (403, #43 AC6). Cookie
        // presence only; requireStaff() still refuses anyone without a staff session.
        if (has(portalCookieOptions(insecure).name)) {
          return new NextResponse(renderPortalForbiddenPage(PORTAL_HOME, LOGIN_PATH), {
            status: FORBIDDEN_STATUS,
            headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          });
        }
        return NextResponse.redirect(new URL(LOGIN_PATH, request.url));
      }
      if (isStaffApiPath(path) && !has(sessionCookieOptions(insecure).name) && has(portalCookieOptions(insecure).name)) {
        // The 0007 error shape, like every Route Handler answer (issue #62).
        return NextResponse.json({ error: { code: "auth.forbidden" } }, { status: FORBIDDEN_STATUS, headers: { "Cache-Control": "no-store" } });
      }
      if (isPortalPath(path) && !has(portalCookieOptions(insecure).name)) {
        // Signed in as staff only: portal pages are for parents and students (403, #44 AC8).
        // Cookie presence only; requirePortal() still refuses anyone without a portal session.
        if (has(sessionCookieOptions(insecure).name)) {
          return new NextResponse(renderStaffOnPortalForbiddenPage(STAFF_HOME, PORTAL_SIGN_IN_PATH), {
            status: FORBIDDEN_STATUS,
            headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          });
        }
        return NextResponse.redirect(new URL(PORTAL_SIGN_IN_PATH, request.url));
      }
      const response = next();
      // A signed portal link (#79) carries its token in the path: never sent as a Referer.
      if (linkToken !== null) response.headers.set("Referrer-Policy", "no-referrer");
      // A password reset (#179) or staff invitation (#77) link carries its secret in the path: the browser must not send it
      // as a Referer to anything (the page also sets <meta name="referrer">, belt and braces).
      if (path.startsWith(PASSWORD_RESET_ROUTE) || path.startsWith(STAFF_INVITATION_ROUTE)) response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    }
  }
}

export const config = {
  // Everything except build assets, image optimisation, the favicon and the liveness check
  // (which must answer on any host, including the container's IP), the readiness and worker
  // checks and the token-protected metrics (issue #183). The favicon and health
  // exclusions are anchored with `$` so look-alikes (`/api/healthz`, `/api/health/x`,
  // `/favicon.icoX`) still go through the proxy; the build-asset prefixes are directories.
  // Must stay a string literal (Next.js reads it statically); src/proxy.test.ts checks it.
  matcher: ["/((?!_next/static/|_next/image$|favicon\\.ico$|api/(?:health(?:/ready|/worker)?|metrics)$).*)"],
};
