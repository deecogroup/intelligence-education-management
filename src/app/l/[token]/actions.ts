"use server";

// Signed portal link actions (issue #79, ADR 0010 §4). One form action for the landing page:
// `intent` is "continue" (the button), "request" (send a code to the number the link was sent
// to) or "verify" (check the code). The link token comes back in a hidden field; every intent
// redeems it again on the server, and the full phone number is read from that answer and passed
// to the code steps. It never goes into the state, the page, a cookie, a URL or a log, and the
// token is never logged or put in an error.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { auditRequestFromHeaders } from "@/lib/audit";
import { redeemPortalLink, type PortalLinkResult } from "@/lib/auth/portal/link";
import { readPortalCookie, setPortalCookie } from "@/lib/auth/portal/cookie";
import { requestCodeStep, verifyCodeStep } from "@/lib/auth/portal/sign-in-steps";
import { getCurrentSite } from "@/lib/tenancy/current";

/** What the landing page shows. Codes only; the page maps them to messages/vi.json. */
export type PortalLinkState =
  | undefined
  /** The link cannot be used here: not valid (unknown, another center's), throttled, or the lookup failed. */
  | { step: "refused"; error: "not_found" | "rate_limited" | "unavailable" }
  /**
   * The sign-in page of the link. `masked` is the number the link was sent to with only its last
   * three digits ("*******123"); null shows the ordinary phone field (the account lost access).
   */
  | {
      step: "sign_in";
      masked: string | null;
      phase: "send" | "code";
      notice?: "used" | "expired" | "cannot_sign_in";
      error?: "invalid_code" | "code_expired" | "rate_limited" | "not_allowed" | "unavailable";
      resent?: boolean;
    };

const intentSchema = z.enum(["continue", "request", "verify"]);
const codeSchema = z.string().trim().max(16);

async function finishSignedIn(result: Extract<PortalLinkResult, { outcome: "signed_in" }>): Promise<never> {
  await setPortalCookie(result.token, result.expiresAt);
  redirect(result.targetPath);
}

export async function portalLinkStep(_prev: PortalLinkState, formData: FormData): Promise<PortalLinkState> {
  if (!(formData instanceof FormData)) return { step: "refused", error: "not_found" };
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return { step: "refused", error: "not_found" };
  const intent = intentSchema.safeParse(formData.get("intent"));
  const token = formData.get("token");
  if (!intent.success || typeof token !== "string") return { step: "refused", error: "not_found" };

  const request = auditRequestFromHeaders(await headers());
  const { tenantId, name: centerName } = site.tenant;
  const result = await redeemPortalLink({
    tenantId,
    linkToken: token,
    request,
    previousSessionToken: await readPortalCookie(),
  });

  switch (result.outcome) {
    case "signed_in":
      // Also for "request" and "verify" posted against a still-live link: same as the button.
      return finishSignedIn(result);
    case "not_found":
      return { step: "refused", error: "not_found" };
    case "rate_limited":
      return { step: "refused", error: "rate_limited" };
    case "unavailable":
      return { step: "refused", error: "unavailable" };
    case "refused":
      return {
        step: "sign_in",
        masked: null,
        phase: "send",
        notice: "cannot_sign_in",
      };
    case "used":
    case "expired": {
      if (!result.phone)
        return {
          step: "sign_in",
          masked: null,
          phase: "send",
          notice: result.outcome,
        };
      const masked = result.phoneMasked;
      if (intent.data === "request") {
        const sent = await requestCodeStep({
          tenantId,
          centerName,
          phone: result.phone,
          resend: formData.get("resend") === "1",
          request,
        });
        if (sent?.step === "code") {
          return {
            step: "sign_in",
            masked,
            phase: "code",
            resent: sent.resent,
            ...(sent.error ? { error: sent.error } : {}),
          };
        }
        const error = sent?.step === "phone" && sent.error === "rate_limited" ? "rate_limited" : "unavailable";
        return { step: "sign_in", masked, phase: "send", error };
      }
      if (intent.data === "verify") {
        const code = codeSchema.safeParse(formData.get("code"));
        const state = await verifyCodeStep({
          tenantId,
          phone: result.phone,
          code: code.success ? code.data.replace(/\s/g, "") : "",
          request,
          redirectTo: result.targetPath,
        });
        const error = state?.step === "code" ? state.error : "unavailable";
        return { step: "sign_in", masked, phase: "code", error };
      }
      return { step: "sign_in", masked, phase: "send", notice: result.outcome };
    }
  }
}
