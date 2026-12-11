// Sign-in and session settings (docs/decisions/0004-auth.md). Pure constants and helpers:
// no I/O, safe to import from tests and from proxy.ts.

/** Session lifetime (0004 §2). Platform defaults; may become tenant settings later. */
export const SESSION_IDLE_MS = 14 * 24 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
/** The idle window is pushed forward in the database at most this often per session. */
export const SESSION_EXTEND_INTERVAL_MS = 60 * 60 * 1000;

/** `login_attempt` rows older than this are deleted (0004 "Tables"). */
export const LOGIN_ATTEMPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Password length rules (0004 §3): 10 to 128 characters, no composition rules. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;
/** Longest email we look up (RFC 5321 path limit). */
export const EMAIL_MAX_LENGTH = 254;

/** Session cookie names. `__Host-`: Secure, Path=/, no Domain, so only this exact host gets it. */
export const SESSION_COOKIE = "__Host-iem_session";
/** Development-only name (AUTH_INSECURE_DEV_COOKIE=1): no prefix, no Secure, http://*.localhost. */
export const DEV_SESSION_COOKIE = "iem_session";

/**
 * Every session cookie name the app may set. proxy.ts and the session lookup only read the one
 * the current settings use (sessionCookieOptions); the other is ignored.
 */
export const SESSION_COOKIE_NAMES = [SESSION_COOKIE, DEV_SESSION_COOKIE] as const;

export type SessionCookieOptions = {
  name: string;
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
};

/**
 * Attributes of the session cookie (0004 §2): HttpOnly, Secure, SameSite=Lax, Path=/ and no
 * Domain, so it goes to the exact center subdomain only and another subdomain cannot set it.
 * `Lax` so links from Zalo messages arrive signed in.
 */
export function sessionCookieOptions(insecureDev: boolean): SessionCookieOptions {
  return insecureDev
    ? { name: DEV_SESSION_COOKIE, httpOnly: true, secure: false, sameSite: "lax", path: "/" }
    : { name: SESSION_COOKIE, httpOnly: true, secure: true, sameSite: "lax", path: "/" };
}

/** Portal session cookie (ADR 0010): separate from staff so one device can hold both. */
export const PORTAL_SESSION_COOKIE = "__Host-iem_portal_session";
/** Development-only portal cookie name (AUTH_INSECURE_DEV_COOKIE=1). */
export const DEV_PORTAL_SESSION_COOKIE = "iem_portal_session";

/** Attributes of the portal session cookie: the same rules as the staff cookie (0004 §2). */
export function portalCookieOptions(insecureDev: boolean): SessionCookieOptions {
  const staff = sessionCookieOptions(insecureDev);
  return { ...staff, name: insecureDev ? DEV_PORTAL_SESSION_COOKIE : PORTAL_SESSION_COOKIE };
}

/**
 * Paths that need a signed-in person. proxy.ts only checks that the right cookie is present
 * and sends everyone else to the matching sign-in page; the real check is requireStaff() or
 * requirePortal() in each layout, page, Server Action and Route Handler.
 *
 * - /staff and /teacher: staff (requireStaff(), staff cookie, /login).
 * - /portal: parents and students (requirePortal(), portal cookie, /portal/sign-in), except
 *   the sign-in page itself.
 * Not protected: "/", /login, /portal/sign-in, the not-found and unavailable answers, and
 * /api/* (route handlers answer 401 themselves; a redirect to an HTML page is wrong for an API).
 */
export const STAFF_PATH_PREFIXES = ["/staff", "/teacher"] as const;
export const PORTAL_PATH_PREFIX = "/portal";
export const PORTAL_SIGN_IN_PATH = "/portal/sign-in";
export const PORTAL_HOME = "/portal";

const under = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export function isStaffPath(pathname: string): boolean {
  return STAFF_PATH_PREFIXES.some((p) => under(pathname, p));
}

export function isPortalPath(pathname: string): boolean {
  return under(pathname, PORTAL_PATH_PREFIX) && !under(pathname, PORTAL_SIGN_IN_PATH);
}

/**
 * Route handlers for staff (everything under /api except the health check and the future
 * portal API). proxy.ts answers 403 there when the browser holds only a portal cookie
 * (#43 AC6); the handlers themselves still answer 401 without a staff session.
 */
export function isStaffApiPath(pathname: string): boolean {
  return under(pathname, "/api") && !under(pathname, "/api/health") && !under(pathname, "/api/portal");
}

/**
 * Signed portal links (issue #79): `/l/<token>` on a center's host. Public: the token is the
 * credential. Returns the token part when `pathname` is exactly `/l/<one segment>`, else null
 * (proxy.ts answers 404 for a link path whose token is not of the right shape, without a render).
 */
export const PORTAL_LINK_PATH_PREFIX = "/l/";
export function portalLinkTokenOf(pathname: string): string | null {
  if (!pathname.startsWith(PORTAL_LINK_PATH_PREFIX)) return null;
  const rest = pathname.slice(PORTAL_LINK_PATH_PREFIX.length);
  return rest.includes("/") ? null : rest;
}

/** Any path that needs a signed-in person (staff or portal). */
export function isProtectedPath(pathname: string): boolean {
  return isStaffPath(pathname) || isPortalPath(pathname);
}

/** How long a portal one-time code is valid (0004 §8); the sign-in page and SMS say so. */
export const PORTAL_CODE_TTL_MINUTES = 5;

/** Where staff land after signing in. */
export const STAFF_HOME = "/staff";
export const LOGIN_PATH = "/login";
