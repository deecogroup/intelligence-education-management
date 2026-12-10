// Staff invitations (issue #77, ADR 0004 §10, migration 0118): constants and pure helpers shared
// by the set-password page, the worker's link minter, the proxy and tests. No I/O and no
// "server-only": the worker (tsx, outside Next) imports it.

/** Route of an invitation link on the center's host: `<origin>/login/invite/<token>`. */
export const STAFF_INVITATION_ROUTE = "/login/invite/";

/** The link that goes into the email. `origin` from portalOrigin(subdomain, APP_ROOT_DOMAIN). */
export function staffInvitationUrl(origin: string, token: string): string {
  return `${origin}${STAFF_INVITATION_ROUTE}${token}`;
}

/** The sign-in page's notice after the password was set: a query flag, never anything personal. */
export const INVITATION_DONE_PARAM = "invited";
export const INVITATION_DONE_VALUE = "done";

/** The sign-in page's address after a successful acceptance. */
export const INVITATION_DONE_PATH = `/login?${INVITATION_DONE_PARAM}=${INVITATION_DONE_VALUE}`;

/** What app_staff_invitation_check answers (the page shows one state each). */
export const INVITATION_STATES = ["valid", "invalid", "used", "expired"] as const;
export type InvitationState = (typeof INVITATION_STATES)[number];
