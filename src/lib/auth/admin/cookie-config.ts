// The support host's session cookie (ADR 0027 §4). Pure: safe to import from proxy.ts and tests.

/** `__Host-`: Secure, Path=/, no Domain, so only the admin host gets it. */
export const ADMIN_SESSION_COOKIE = "__Host-iem_admin_session";
/** Development-only name (AUTH_INSECURE_DEV_COOKIE=1): no prefix, no Secure. */
export const DEV_ADMIN_SESSION_COOKIE = "iem_admin_session";

export type AdminCookieOptions = { name: string; httpOnly: true; secure: boolean; sameSite: "strict"; path: "/" };

/** No lifetime: a session cookie. The database ends the session (15 minutes idle, 4 hours in total). */
export function adminCookieOptions(insecureDev: boolean): AdminCookieOptions {
  const base = { httpOnly: true, sameSite: "strict", path: "/" } as const;
  return insecureDev
    ? { ...base, name: DEV_ADMIN_SESSION_COOKIE, secure: false }
    : { ...base, name: ADMIN_SESSION_COOKIE, secure: true };
}
