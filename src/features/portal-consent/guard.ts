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
  if (!portalConsentEnabled() || session.kind !== "guardian") return;
  const children = await withTenant(anonymousContext(session.tenantId), (tx) => portalConsentStatus(tx, session.portalAccountId));
  if (consentPending(children)) redirect(PORTAL_CONSENT_PATH);
}
