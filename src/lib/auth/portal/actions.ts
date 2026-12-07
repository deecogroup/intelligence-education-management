"use server";

// Portal sign-in Server Actions (issue #43, ADR 0010). Next.js checks Origin against Host for
// Server Actions; each action resolves the center from the host and trusts only the phone
// and the code typed.
import { after } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { anonymousContext, withTenant } from "@/db";
import { audit, auditRequestFromHeaders } from "@/lib/audit";
import { sendOneTimeCode } from "@/lib/messaging/one-time-code";
import { getCurrentSite } from "@/lib/tenancy/current";
import { PORTAL_HOME, PORTAL_SIGN_IN_PATH } from "../config";
import { isWellFormedToken } from "../token";
import { clearPortalCookie, readPortalCookie, setPortalCookie } from "./cookie";
import { deletePortalSession, requestPortalCode, verifyPortalCode } from "./service";

/** What the sign-in page shows. Codes only; the form maps them to messages/vi.json. */
export type PortalSignInState =
  | { step: "phone"; error?: "invalid_phone" | "rate_limited" | "unavailable"; phone?: string }
  | { step: "code"; phone: string; error?: "invalid_code" | "code_expired" | "rate_limited" | "not_allowed"; resent?: boolean }
  | undefined;

const phoneSchema = z.string().trim().min(1).max(32);

/** Step 1: ask for a code. The same answer whether or not the number may sign in. */
export async function requestCode(_prev: PortalSignInState, formData: FormData): Promise<PortalSignInState> {
  if (!(formData instanceof FormData)) return { step: "phone", error: "invalid_phone" };
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return { step: "phone", error: "unavailable" };
  const phone = phoneSchema.safeParse(formData.get("phone"));
  if (!phone.success) return { step: "phone", error: "invalid_phone" };
  const resend = formData.get("resend") === "1";

  const request = auditRequestFromHeaders(await headers());
  const { tenantId, name: centerName } = site.tenant;
  const result = await requestPortalCode({ tenantId, phone: phone.data, request });
  if (!result.ok) {
    if (resend && result.error === "rate_limited") return { step: "code", phone: phone.data, error: "rate_limited" };
    return { step: "phone", error: result.error, phone: phone.data };
  }
  const toSend = result.send;
  if (toSend) {
    // After the response, so its timing does not depend on whether the number may sign in or
    // on the provider (ADR 0010). sendOneTimeCode logs the attempt; errors never carry the code.
    after(async () => {
      try {
        await sendOneTimeCode({ tenantId, centerName, phone: toSend.phone, code: toSend.code, purpose: "portal_sign_in", locale: "vi" });
      } catch {
        console.error("portal sign-in: sending a one-time code failed");
      }
    });
  }
  return { step: "code", phone: phone.data, resent: resend || undefined };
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
  const typed = code.success ? code.data.replace(/\s/g, "") : "";

  const h = await headers();
  const request = auditRequestFromHeaders(h);
  const tenantId = site.tenant.tenantId;
  const result = await verifyPortalCode({ tenantId, phone: phone.data, code: typed, request });
  if (!result.ok) {
    if (result.error === "invalid_phone") return { step: "phone", error: "invalid_phone" };
    return { step: "code", phone: phone.data, error: result.error };
  }

  // A new token at every sign-in: end this browser's previous portal session, if any.
  const previous = await readPortalCookie();
  if (isWellFormedToken(previous)) {
    await withTenant(anonymousContext(tenantId), async (tx) => {
      const accountId = await deletePortalSession(tx, previous);
      if (accountId) {
        await audit(anonymousContext(tenantId), "portal.sign_out", "portal_account", accountId, undefined, {
          tx,
          request,
          actor: { type: "anonymous" },
        });
      }
    });
  }
  await setPortalCookie(result.token, result.expiresAt);
  redirect(PORTAL_HOME);
}

/** Ends the portal session on the server (row deleted), clears the cookie, back to sign-in. */
export async function portalSignOut(): Promise<void> {
  const site = await getCurrentSite();
  if (site.kind === "tenant") {
    const token = await readPortalCookie();
    if (isWellFormedToken(token)) {
      const tenantId = site.tenant.tenantId;
      const request = auditRequestFromHeaders(await headers());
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
