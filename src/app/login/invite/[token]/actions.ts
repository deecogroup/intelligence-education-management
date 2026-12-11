"use server";

// Sets the password with a staff invitation link (issue #77, ADR 0004 §10). Public: the token is
// the credential, and the link is used up only here (a POST), never by opening the page. The token
// comes back in a hidden field; it is never logged or put in an error. Nobody is signed in: the
// person is sent to the sign-in page and signs in with the new password.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auditRequestFromHeaders } from "@/lib/audit";
import { PASSWORD_MAX_LENGTH } from "@/lib/auth/config";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { INVITATION_DONE_PATH, STAFF_INVITATION_ROUTE } from "@/lib/auth/staff-invitation/contract";
import { acceptInvitation } from "@/lib/auth/staff-invitation/service";
import { isWellFormedToken } from "@/lib/auth/token";
import { getCurrentSite } from "@/lib/tenancy/current";

/** What the form shows. Codes only; the form maps them to messages/vi.json. */
export type AcceptInvitationState = { error: "too_short" | "too_long" | "mismatch" | "unavailable" } | undefined;

export async function acceptInvitationAction(_prev: AcceptInvitationState, formData: FormData): Promise<AcceptInvitationState> {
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
    result = await acceptInvitation({
      tenantId: site.tenant.tenantId,
      token: token as string,
      password,
      request: auditRequestFromHeaders(h),
    });
  } catch {
    // The error's parameters hold the token hash and the password hash: log a fixed line only.
    console.error("staff invitation failed");
    return { error: "unavailable" };
  }
  switch (result.outcome) {
    case "accepted":
      redirect(INVITATION_DONE_PATH);
    case "too_short":
      return { error: "too_short" };
    case "too_long":
      return { error: "too_long" };
    default:
      // Used, expired or not valid any more (another tab used it, the owner sent a new one): the
      // page shows which, from the database.
      redirect(`${STAFF_INVITATION_ROUTE}${token as string}`);
  }
}
