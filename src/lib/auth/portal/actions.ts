"use server";

// Portal sign-in Server Actions (issue #43, ADR 0010). Next.js checks Origin against Host for
// Server Actions; each action resolves the center from the host and trusts only the phone
// and the code typed.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { anonymousContext, withTenant } from "@/db";
import { audit, auditRequestFromHeaders } from "@/lib/audit";
import { getCurrentSite } from "@/lib/tenancy/current";
import { PORTAL_SIGN_IN_PATH } from "../config";
import { isWellFormedToken } from "../token";
import { clearPortalCookie, readPortalCookie } from "./cookie";
import { deletePortalSession } from "./service";
import { requestCodeStep, verifyCodeStep, type PortalSignInState } from "./sign-in-steps";

export type { PortalSignInState } from "./sign-in-steps";

const phoneSchema = z.string().trim().min(1).max(32);

/** Step 1: ask for a code. The same answer whether or not the number may sign in. */
export async function requestCode(_prev: PortalSignInState, formData: FormData): Promise<PortalSignInState> {
  if (!(formData instanceof FormData)) return { step: "phone", error: "invalid_phone" };
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return { step: "phone", error: "unavailable" };
  const phone = phoneSchema.safeParse(formData.get("phone"));
  if (!phone.success) return { step: "phone", error: "invalid_phone" };
  return requestCodeStep({
    tenantId: site.tenant.tenantId,
    centerName: site.tenant.name,
    phone: phone.data,
    resend: formData.get("resend") === "1",
    request: auditRequestFromHeaders(await headers()),
  });
}

const codeSchema = z.string().trim().max(16);

/** Step 2: check the code; on success set the portal cookie and go to the portal home. */
export async function verifyCode(_prev: PortalSignInState, formData: FormData): Promise<PortalSignInState> {
  if (!(formData instanceof FormData)) return undefined;
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return undefined;
  const phone = phoneSchema.safeParse(formData.get("phone"));
  if (!phone.success) return { step: "phone", error: "invalid_phone" };
  const code = codeSchema.safeParse(formData.get("code"));
  return verifyCodeStep({
    tenantId: site.tenant.tenantId,
    phone: phone.data,
    code: code.success ? code.data.replace(/\s/g, "") : "",
    request: auditRequestFromHeaders(await headers()),
  });
}

/** Ends the portal session on the server (row deleted), clears the cookie, back to sign-in. */
export async function portalSignOut(): Promise<void> {
  const site = await getCurrentSite();
  if (site.kind === "tenant") {
    const token = await readPortalCookie();
    if (isWellFormedToken(token)) {
      const tenantId = site.tenant.tenantId;
      const request = auditRequestFromHeaders(await headers());
      try {
        await withTenant(anonymousContext(tenantId), async (tx) => {
          const accountId = await deletePortalSession(tx, token);
          if (accountId) {
            await audit(anonymousContext(tenantId), "portal.sign_out", "portal_account", accountId, undefined, {
              tx,
              request,
              actor: { type: "anonymous" },
            });
          }
        });
      } catch {
        // The error's params hold the session-token hash: log a fixed line only (ADR 0010 section 4).
        // The cookie is still cleared below; the row expires on its own.
        console.error("portal sign-out: deleting the session failed");
      }
    }
  }
  await clearPortalCookie();
  redirect(PORTAL_SIGN_IN_PATH);
}

/** The sign-in page's one form action: `intent` is "request" (send or resend) or "verify". */
export async function portalSignInStep(prev: PortalSignInState, formData: FormData): Promise<PortalSignInState> {
  if (!(formData instanceof FormData)) return undefined;
  return formData.get("intent") === "verify" ? verifyCode(prev, formData) : requestCode(prev, formData);
}
