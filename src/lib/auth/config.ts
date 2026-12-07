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

/**
 * Paths that need a signed-in user. proxy.ts only checks that a session cookie is present
 * and sends everyone else to /login; the real check is requireStaff() in each layout, page,
 * Server Action and Route Handler.
 *
 * - /staff and /teacher: staff (requireStaff()).
 * - /portal: parents and students sign in with a one-time code later (week 2). Until then the
 *   portal is closed to the public and gated by requireStaff() like the staff areas.
 * Not protected: "/", /login, the not-found and unavailable answers, and /api/* (route
 * handlers answer 401 themselves; a redirect to an HTML page is wrong for an API).
 */
export const PROTECTED_PATH_PREFIXES = ["/staff", "/teacher", "/portal"] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Where staff land after signing in. */
export const STAFF_HOME = "/staff";
export const LOGIN_PATH = "/login";
