"use server";

// "Quên mật khẩu" Server Action (issue #179, ADR 0004 §9). Public: no session. The center comes
// from the host; the page answers every email the same way (sent, or the same neutral notice
// when throttled), so nothing tells whether an address has an account.
import { headers } from "next/headers";
import { auditRequestFromHeaders } from "@/lib/audit";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { EMAIL_MAX_LENGTH } from "@/lib/auth/config";
import { requestPasswordReset } from "@/lib/auth/password-reset/service";
import { getCurrentSite } from "@/lib/tenancy/current";

/** What the form shows. Codes only; the form maps them to messages/vi.json. */
export type ForgotPasswordState = { step: "sent" } | { step: "form"; error: "invalid" } | undefined;

export async function requestPasswordResetAction(
  _prev: ForgotPasswordState,
  formData: FormData,
): Promise<ForgotPasswordState> {
  if (!(formData instanceof FormData)) return { step: "form", error: "invalid" };
  const h = await headers();
  // Next.js already compares Origin with Host for Server Actions; this is the stricter check of
  // the other public auth endpoints (the exact host, no sibling subdomain).
  if (!isSameOriginRequest(h)) return { step: "form", error: "invalid" };
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return { step: "form", error: "invalid" };
  const raw = formData.get("email");
  const email = typeof raw === "string" ? raw.trim() : "";
  // The shape of the input only, never whether an account exists.
  if (email.length < 3 || email.length > EMAIL_MAX_LENGTH || !email.includes("@")) return { step: "form", error: "invalid" };
  try {
    await requestPasswordReset({ tenantId: site.tenant.tenantId, email, request: auditRequestFromHeaders(h) });
  } catch {
    // Never log the error (its parameters hold the address). A failure answers as a success
    // would: an error page for some addresses only would tell which ones exist.
    console.error("password reset request failed");
  }
  return { step: "sent" };
}
