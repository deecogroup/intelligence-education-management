// Staff password reset by email (issue #179, ADR 0004 §9, migration 0114): constants and pure
// helpers shared by the request page, the reset page, the worker's link minter and tests. No I/O
// and no "server-only": the worker (tsx, outside Next) imports it.

/** Where a signed-out staff member asks for a reset link (linked from the sign-in page). */
export const FORGOT_PASSWORD_PATH = "/login/forgot";

/** Route of a reset link on the center's host: `<origin>/login/reset/<token>`. */
export const PASSWORD_RESET_ROUTE = "/login/reset/";

/** The link that goes into the email. `origin` from portalOrigin(subdomain, APP_ROOT_DOMAIN). */
export function passwordResetUrl(origin: string, token: string): string {
  return `${origin}${PASSWORD_RESET_ROUTE}${token}`;
}

/** The sign-in page's notice after a reset: a query flag, never anything personal. */
export const PASSWORD_RESET_DONE_PARAM = "reset";
export const PASSWORD_RESET_DONE_VALUE = "done";

/** The sign-in page's address after a successful reset. */
export const PASSWORD_RESET_DONE_PATH = `/login?${PASSWORD_RESET_DONE_PARAM}=${PASSWORD_RESET_DONE_VALUE}`;

export type PasswordResetLimits = {
  maxPerEmail: number;
  maxPerIp: number;
  windowMinutes: number;
};
