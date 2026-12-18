"use server";

// Consent withdrawal (issue #175, ADR 0010 §5): a parent or an adult student withdraws or grants
// again the messages and portal consent. requirePortal() first; the center and the account come
// from the session, never from the input. Behind FEATURE_CONSENT_WITHDRAWAL (off: not_found).
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { anonymousContext, withTenant } from "@/db";
import { consentWithdrawalEnabled } from "@/features/consent-withdrawal/flag";
import { changeConsent } from "@/features/consent-withdrawal/service";
import { portalConsentPending } from "@/features/portal-consent/guard";
import { audit, auditRequestFromHeaders } from "@/lib/audit";
import { PORTAL_SIGN_IN_PATH } from "@/lib/auth/config";
import { requirePortal } from "@/lib/auth/portal";
import { clearPortalCookie, readPortalCookie } from "@/lib/auth/portal/cookie";
import { deletePortalSession } from "@/lib/auth/portal/service";
import { isWellFormedToken } from "@/lib/auth/token";
import { fail, type Result } from "@/lib/errors";

export async function changeConsentAction(input: unknown): Promise<Result<{ changed: boolean }>> {
  const session = await requirePortal();
  if (!consentWithdrawalEnabled()) return fail("not_found");
  // The page redirects to the consent screen (#45) first; a direct post is refused the same way,
  // so no decision is recorded before the parent has answered the first consent screen (AC4).
  if (await portalConsentPending(session)) return fail("portal.consent_pending");
  const request = auditRequestFromHeaders(await headers());
  const ctx = anonymousContext(session.tenantId);
  const result = await withTenant(ctx, (tx) => changeConsent(tx, session, input, request));
  if (!result.ok) return result;
  if (result.data.remaining > 0) return { ok: true, data: { changed: result.data.changed } };

  // Nothing is left to show: end the session now and say why on the sign-in page.
  const token = await readPortalCookie();
  if (isWellFormedToken(token)) {
    await withTenant(ctx, async (tx) => {
      const accountId = await deletePortalSession(tx, token);
      if (accountId) await audit(ctx, "portal.sign_out", "portal_account", accountId, undefined, { tx, request, actor: { type: "anonymous" } });
    });
  }
  await clearPortalCookie();
  redirect(`${PORTAL_SIGN_IN_PATH}?notice=consent_withdrawn`);
}
