"use server";

// Sets the new password with a reset link (issue #179, ADR 0004 §9). Public: the token is the
// credential, and the link is used up only here (a POST), never by opening the page. The token
// comes back in a hidden field; it is never logged or put in an error. Nobody is signed in:
// every session of the login was ended and the person signs in again with the new password.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auditRequestFromHeaders } from "@/lib/audit";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { PASSWORD_MAX_LENGTH } from "@/lib/auth/config";
import { PASSWORD_RESET_DONE_PATH, PASSWORD_RESET_ROUTE } from "@/lib/auth/password-reset/contract";
import { redeemPasswordReset } from "@/lib/auth/password-reset/service";
import { isWellFormedToken } from "@/lib/auth/token";
import { getCurrentSite } from "@/lib/tenancy/current";

/** What the form shows. Codes only; the form maps them to messages/vi.json. */
export type ResetPasswordState = { error: "too_short" | "too_long" | "mismatch" | "unavailable" } | undefined;

export async function resetPasswordAction(_prev: ResetPasswordState, formData: FormData): Promise<ResetPasswordState> {
  if (!(formData instanceof FormData)) return { error: "unavailable" };
  const h = await headers();
  if (!isSameOriginRequest(h)) return { error: "unavailable" };
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return { error: "unavailable" };
  const token = formData.get("token");
  const password = formData.get("password");
  const confirm = formData.get("confirm");
  if (!isWellFormedToken(typeof token === "string" ? token : null) || typeof password !== "string" || typeof confirm !== "string") {
    return { error: "unavailable" };
  }
  // Over-long input is refused before hashing (the form's maxLength is only a convenience).
  if (password.length > PASSWORD_MAX_LENGTH * 4) return { error: "too_long" };
  if (password !== confirm) return { error: "mismatch" };

  let result;
  try {
    result = await redeemPasswordReset({
      tenantId: site.tenant.tenantId,
      token: token as string,
      password,
      request: auditRequestFromHeaders(h),
    });
  } catch {
    // The error's parameters hold the token hash and the password hash: log a fixed line only.
    console.error("password reset failed");
    return { error: "unavailable" };
  }
  switch (result.outcome) {
    case "reset":
      redirect(PASSWORD_RESET_DONE_PATH);
    case "too_short":
      return { error: "too_short" };
    case "too_long":
      return { error: "too_long" };
    default:
      // Used, expired or not valid any more (another tab used it, 60 minutes passed): the page
      // shows which, from the database.
      redirect(`${PASSWORD_RESET_ROUTE}${token as string}`);
  }
}
