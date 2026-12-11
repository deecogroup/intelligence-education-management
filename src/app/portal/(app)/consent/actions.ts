"use server";

// Portal consent (issue #45): the parent's answers. requirePortal() first (0007); the center and
// the account come from the session, never from the input.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { anonymousContext, withTenant } from "@/db";
import { recordPortalConsent } from "@/features/portal-consent/service";
import { audit, auditRequestFromHeaders } from "@/lib/audit";
import { PORTAL_HOME, PORTAL_SIGN_IN_PATH } from "@/lib/auth/config";
import { requirePortal } from "@/lib/auth/portal";
import { clearPortalCookie, readPortalCookie } from "@/lib/auth/portal/cookie";
import { deletePortalSession } from "@/lib/auth/portal/service";
import { isWellFormedToken } from "@/lib/auth/token";
import { fail, type Result } from "@/lib/errors";
import { portalConsentEnabled } from "@/features/portal-consent/flag";

export async function recordPortalConsentAction(input: unknown): Promise<Result<never>> {
  const session = await requirePortal();
  if (!portalConsentEnabled()) return fail("not_found");
  const request = auditRequestFromHeaders(await headers());
  const ctx = anonymousContext(session.tenantId);
  const result = await withTenant(ctx, (tx) => recordPortalConsent(tx, session, input, request));
  if (!result.ok) return result;
  if (result.data.remaining > 0) redirect(PORTAL_HOME);

  // AC4: the portal was declined for every child, so there is nothing left to show. End the
  // session now (the next request would drop it anyway) and say why on the sign-in page.
  const token = await readPortalCookie();
  if (isWellFormedToken(token)) {
    await withTenant(ctx, async (tx) => {
      const accountId = await deletePortalSession(tx, token);
      if (accountId) await audit(ctx, "portal.sign_out", "portal_account", accountId, undefined, { tx, request, actor: { type: "anonymous" } });
    });
  }
  await clearPortalCookie();
  redirect(`${PORTAL_SIGN_IN_PATH}?notice=consent_declined`);
}
