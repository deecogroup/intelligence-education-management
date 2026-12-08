import "server-only";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { anonymousContext, withTenant } from "@/db";
import { audit, type AuditRequest } from "@/lib/audit";
import { sendOneTimeCode } from "@/lib/messaging/one-time-code";
import { PORTAL_HOME } from "../config";
import { isWellFormedToken } from "../token";
import { readPortalCookie, setPortalCookie } from "./cookie";
import { deletePortalSession, requestPortalCode, verifyPortalCode } from "./service";

// The two code steps of portal sign-in, shared by the sign-in page's actions (phone typed) and
// the signed-link page's actions (phone read from the link on the server, issue #79). The phone
// here is always the full number; callers decide what, if anything, goes back to the browser.

/** What the sign-in page shows. Codes only; the form maps them to messages/vi.json. */
export type PortalSignInState =
  | { step: "phone"; error?: "invalid_phone" | "rate_limited" | "unavailable"; phone?: string }
  | { step: "code"; phone: string; error?: "invalid_code" | "code_expired" | "rate_limited" | "not_allowed" | "unavailable"; resent?: boolean }
  | undefined;

/** Step 1: ask for a code. The same answer whether or not the number may sign in. */
export async function requestCodeStep(input: {
  tenantId: string;
  centerName: string;
  phone: string;
  resend: boolean;
  request: AuditRequest;
}): Promise<PortalSignInState> {
  const { tenantId, centerName, phone, resend, request } = input;
  let result: Awaited<ReturnType<typeof requestPortalCode>>;
  try {
    result = await requestPortalCode({ tenantId, phone, request });
  } catch {
    // A failed query's error carries its parameters (the full phone): never log or rethrow it (ADR 0010 section 4).
    console.error("portal sign-in: requesting a one-time code failed");
    return { step: "phone", error: "unavailable", phone };
  }
  if (!result.ok) {
    if (resend && result.error === "rate_limited") return { step: "code", phone, error: "rate_limited" };
    return { step: "phone", error: result.error, phone };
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
  return { step: "code", phone, resent: resend || undefined };
}

/**
 * A new token at every sign-in: ends this browser's previous portal session, if any. Returns
 * false when the query failed (logged without the cause: its params hold the token hash).
 */
export async function endPreviousPortalSession(tenantId: string, request: AuditRequest): Promise<boolean> {
  const previous = await readPortalCookie();
  if (!isWellFormedToken(previous)) return true;
  try {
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
    return true;
  } catch {
    console.error("portal sign-in: ending the previous session failed");
    return false;
  }
}

/** Step 2: check the code; on success set the portal cookie and go to `redirectTo`. */
export async function verifyCodeStep(input: {
  tenantId: string;
  phone: string;
  code: string;
  request: AuditRequest;
  redirectTo?: string;
}): Promise<PortalSignInState> {
  const { tenantId, phone, code, request } = input;
  let result: Awaited<ReturnType<typeof verifyPortalCode>>;
  try {
    result = await verifyPortalCode({ tenantId, phone, code, request });
  } catch {
    console.error("portal sign-in: verifying a one-time code failed");
    return { step: "code", phone, error: "unavailable" };
  }
  if (!result.ok) {
    if (result.error === "invalid_phone") return { step: "phone", error: "invalid_phone" };
    return { step: "code", phone, error: result.error };
  }
  if (!(await endPreviousPortalSession(tenantId, request))) return { step: "code", phone, error: "unavailable" };
  await setPortalCookie(result.token, result.expiresAt);
  redirect(input.redirectTo ?? PORTAL_HOME);
}
