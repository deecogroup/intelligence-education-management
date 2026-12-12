// The portal link of a message (issue #79 worker side, #230 item 3; ADR 0010 §4, ADR 0011 §5).
// Pure helpers and the two database calls the delivery pipeline makes as the system actor of a
// tenant. The token exists only in memory: it goes into the text handed to the channel and
// nowhere else (the stored text is redacted, the database holds sha256(token) only).
import { sql } from "drizzle-orm";
import type { MessageType, Tx } from "@/db";
import {
  PORTAL_HOME_PATH,
  generatePortalLinkToken,
  hashPortalLinkToken,
  isPortalLinkTargetPath,
  portalLinkUrl,
  portalOrigin,
  type PortalLinkCreateRow,
} from "@/lib/auth/portal/link-contract";

/**
 * The portal page a link of each type opens (a path the database accepts: `/portal` or below).
 * Types without an entry open the portal home. The lesson report and homework links open the
 * lessons list here; with the lesson's session id they open that lesson (portalLinkTarget).
 */
export const PORTAL_LINK_TARGET_PATHS: Partial<Record<MessageType, string>> = {
  lesson_report_ready: "/portal/learning",
  homework_reminder: "/portal/learning",
  makeup_confirmation: "/portal/schedule",
  schedule_change: "/portal/schedule",
  class_change: "/portal/schedule",
  consent_request: "/portal/consent",
  payment_reminder: "/portal/payments",
  overdue_reminder: "/portal/payments",
  // 0139 (#128): portal home until a renewal page exists.
  renewal_reminder: PORTAL_HOME_PATH,
};

/** Where a message's link opens. */
export function portalLinkTarget(
  type: MessageType,
  classSessionId?: string | null,
  studentId?: string | null,
): string {
  const lesson = (type === "lesson_report_ready" || type === "homework_reminder") && classSessionId;
  const path = lesson
    ? `/portal/learning/${classSessionId}${studentId ? `?child=${studentId}` : ""}`
    : (PORTAL_LINK_TARGET_PATHS[type] ?? PORTAL_HOME_PATH);
  if (!isPortalLinkTargetPath(path)) throw new Error(`not a portal path: ${path}`);
  return path;
}

/** The tenant's portal origin from app_tenant_subdomain() (system actor), or null without a subdomain. */
export async function readPortalOrigin(tx: Tx, rootDomain: string): Promise<string | null> {
  const [r] = (await tx.execute(sql`select app_tenant_subdomain() as s`)) as unknown as { s: string | null }[];
  return r?.s ? portalOrigin(r.s, rootDomain) : null;
}

/**
 * Mints a link for a message that is about to be sent and returns the address for `{lien_ket}`:
 * `<origin>/l/<token>` when the recipient has an eligible account (the earlier link of the
 * message ends: one live link per message), else the plain `<origin>/portal` (sign-in with a
 * code). Call it in the transaction that sets `sending`, never for a render-only check.
 */
export async function mintPortalLink(
  tx: Tx,
  messageId: string,
  target: string,
  origin: string,
  generateToken: () => string = generatePortalLinkToken,
): Promise<string> {
  const token = generateToken();
  const [row] = (await tx.execute(
    sql`select portal_account_id, expires_at
          from app_portal_link_create(${messageId}, ${hashPortalLinkToken(token)}, ${target})`,
  )) as unknown as PortalLinkCreateRow[];
  return row ? portalLinkUrl(origin, token) : `${origin}${PORTAL_HOME_PATH}`;
}
