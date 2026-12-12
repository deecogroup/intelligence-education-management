// Signed portal links (issue #79, migration 0040_portal_links, ADR 0010 §4, ADR 0011 §5): the
// shared constants, pure helpers and row types of the contract. No I/O and no "server-only", so
// the message worker (mints links), the portal link route (redeems them) and unit tests can all
// import it. The database functions are the source of truth for every rule here; the helpers
// only let callers fail early and build URLs the same way.
import { PORTAL_LINK_TARGET_PATH_MAX, PORTAL_LINK_TARGET_PATH_PATTERN, PORTAL_LINK_TOKEN_IN_TEXT_PATTERN, type MessageType } from "@/db/schema";
import { generateSessionToken, hashSessionToken, isWellFormedToken } from "../token";

/** Route of a link on the center's host: `https://<center>.<root>/l/<token>`. */
export const PORTAL_LINK_ROUTE = "/l/";

/** Tenant setting with a link's lifetime in whole days (app_portal_link_create). */
export const PORTAL_LINK_VALID_DAYS_SETTING = "portal.link_valid_days";
export const PORTAL_LINK_VALID_DAYS = { default: 7, min: 1, max: 30 } as const;

/**
 * Days a used or expired link row is kept after its expiry, so an old link still finds its
 * phone and target for the sign-in page (#79 AC3). The anonymous cleanup deletes
 * `portal_link_token` rows with `expires_at < now() - PORTAL_LINK_RETENTION_DAYS` (the app role
 * has DELETE and SELECT of `tenant_id` and `expires_at` only).
 */
export const PORTAL_LINK_RETENTION_DAYS = 30;

/** What replaces the token in the text stored in `message.rendered_text`. */
export const PORTAL_LINK_STORED_TOKEN = "***";

/** Types whose Zalo text carries `{lien_ket}`; app_portal_link_create mints links for these only. */
export const PORTAL_LINK_MESSAGE_TYPES = [
  "lesson_report_ready",
  "homework_reminder",
  "makeup_confirmation",
  "schedule_change",
  "class_change",
  "consent_request",
  // 0136 (#119): the tuition reminders open the portal's payments page.
  "payment_reminder",
  "overdue_reminder",
  // 0139 (#128): the renewal reminder opens the portal home (no renewal page yet).
  "renewal_reminder",
] as const satisfies readonly MessageType[];

/** Where a link opens when the caller has no more precise page. */
export const PORTAL_HOME_PATH = "/portal";

/** A stand-in with the length of a real token, for render checks that must not mint anything. */
export const PORTAL_LINK_PLACEHOLDER_TOKEN = "x".repeat(43);

/** A new link token: 32 random bytes, base64url (43 characters), like a session token. */
export function generatePortalLinkToken(): string {
  return generateSessionToken();
}

/** True for the shape of a link token; anything else is answered "not found" without a query. */
export function isWellFormedPortalLinkToken(token: string | null | undefined): token is string {
  return isWellFormedToken(token);
}

/** sha256(token) as 64 lowercase hex characters: the only form the database ever sees. */
export function hashPortalLinkToken(token: string): string {
  return hashSessionToken(token);
}

const TARGET_PATH = new RegExp(PORTAL_LINK_TARGET_PATH_PATTERN);

/**
 * A portal page a link may open (and the sign-in page may return to): `/portal` or below, no
 * dot segments, no `//`, safe characters, at most 500 characters. Same rule as the database
 * (portal_link_token_target_path_check). Never redirect to a path that fails it.
 */
export function isPortalLinkTargetPath(path: string | null | undefined): path is string {
  return typeof path === "string" && path.length <= PORTAL_LINK_TARGET_PATH_MAX && TARGET_PATH.test(path);
}

const LOCAL_ROOT = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * The portal origin of a center: `https://<subdomain>.<root domain>` (`http://` when the root
 * domain is localhost, development only). `subdomain` comes from app_tenant_subdomain(),
 * `rootDomain` from APP_ROOT_DOMAIN.
 */
export function portalOrigin(subdomain: string, rootDomain: string): string {
  const root = rootDomain.trim().toLowerCase();
  return `${LOCAL_ROOT.test(root) ? "http" : "https"}://${subdomain}.${root}`;
}

/** The link that goes into `{lien_ket}`. */
export function portalLinkUrl(origin: string, token: string): string {
  return `${origin}${PORTAL_LINK_ROUTE}${token}`;
}

const TOKEN_IN_TEXT = new RegExp(`${PORTAL_LINK_TOKEN_IN_TEXT_PATTERN}[A-Za-z0-9_-]*`, "g");

/**
 * The text to store in `message.rendered_text`: every link token replaced by
 * PORTAL_LINK_STORED_TOKEN. The channel gets the real text; the database refuses a stored text
 * that still carries a token (message_no_link_token_check).
 */
export function redactPortalLinkTokens(text: string): string {
  return text.replace(TOKEN_IN_TEXT, `${PORTAL_LINK_ROUTE}${PORTAL_LINK_STORED_TOKEN}`);
}

/** One row of `app_portal_link_create(message_id, token_hash, target_path)`; no row = no link. */
export type PortalLinkCreateRow = { portal_account_id: string; expires_at: Date | string };

/** Outcomes of `app_portal_link_redeem` (ADR 0010 §4). */
export const PORTAL_LINK_REDEEM_OUTCOMES = [
  "signed_in",
  "used",
  "expired",
  "not_found",
  "not_eligible",
  "account_disabled",
  "rate_limited",
] as const;
export type PortalLinkRedeemOutcome = (typeof PORTAL_LINK_REDEEM_OUTCOMES)[number];

/** One row of `app_portal_link_redeem(token_hash, ip_bucket, max_failures, window_minutes)`. */
export type PortalLinkRedeemRow = {
  outcome: PortalLinkRedeemOutcome;
  /** `signed_in`, `not_eligible`, `account_disabled`. */
  portal_account_id: string | null;
  kind: "guardian" | "student" | null;
  /** `signed_in`: the account's eligible students, sorted; otherwise empty. */
  student_ids: string[];
  /** `signed_in`, `used`, `expired`: the portal page the link opens. */
  target_path: string | null;
  /**
   * `used`, `expired` only, and only while the account still holds the number the link was sent
   * to. SERVER ONLY: never put it in the page, a cookie, a URL or a log. The sign-in page shows
   * `phone_masked`; its "send code" and "verify code" actions post the link token, call the
   * redeem again and pass this phone to requestPortalCode / verifyPortalCode (ADR 0010 §4).
   */
  phone: string | null;
  /**
   * The number the link was sent to, masked (`*******` + last three digits); never the account's
   * current number. `signed_in`, `not_eligible`, `account_disabled` (audit `recipientMasked`),
   * and `used` / `expired` when `phone` is set (shown on the sign-in page).
   */
  phone_masked: string | null;
};
