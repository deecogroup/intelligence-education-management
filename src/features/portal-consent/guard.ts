import "server-only";
import { redirect } from "next/navigation";
import { anonymousContext, withTenant } from "@/db";
import type { PortalSession } from "@/lib/auth/portal";
import { portalConsentEnabled } from "./flag";
import { consentPending } from "./schema";
import { portalConsentStatus } from "./service";

export const PORTAL_CONSENT_PATH = "/portal/consent";

/**
 * AC1: every portal page that may show child data calls this right after requirePortal(): while
 * a child has no granted portal consent, the parent goes to the consent screen first.
 */
export async function requirePortalConsent(session: PortalSession): Promise<void> {
  if (await portalConsentPending(session)) redirect(PORTAL_CONSENT_PATH);
}

/**
 * The same check without the redirect, for server actions that answer with a Result: true while
 * a guardian's child has no granted portal consent (the database lets such children through
 * until a consent row exists, so the actions must refuse).
 */
export async function portalConsentPending(session: PortalSession): Promise<boolean> {
  if (!portalConsentEnabled() || session.kind !== "guardian") return false;
  const children = await withTenant(anonymousContext(session.tenantId), (tx) => portalConsentStatus(tx, session.portalAccountId));
  return consentPending(children);
}
