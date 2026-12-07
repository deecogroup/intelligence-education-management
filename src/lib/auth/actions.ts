"use server";

// Sign-in and sign-out Server Actions (issue #5, 0004). Next.js checks Origin against Host for
// Server Actions; each action resolves the center from the host itself and trusts no client
// input beyond the email and password.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { withTenant } from "@/db";
import { auditRequestFromHeaders, auditSignOut } from "@/lib/audit";
import { env } from "@/lib/env";
import { getCurrentSite } from "@/lib/tenancy/current";
import { EMAIL_MAX_LENGTH, LOGIN_PATH, PASSWORD_MAX_LENGTH, STAFF_HOME } from "./config";
import { clearSessionCookie, readSessionCookie, setSessionCookie } from "./cookie";
import { getSession } from "./current";
import { deleteSessionByToken, preSignInContext } from "./session";
import { signInWithPassword } from "./sign-in";
import { isWellFormedToken } from "./token";

/** What the login form shows. Codes only; the form maps them to messages/vi.json. */
export type SignInState = { error: "invalid" | "rate_limited"; retryMinutes?: number } | undefined;

const signInSchema = z.object({
  email: z.string().trim().min(1).max(EMAIL_MAX_LENGTH),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH * 4),
});

export async function signIn(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const site = await getCurrentSite();
  // proxy.ts answers every other host; never sign in without an active center.
  if (site.kind !== "tenant") return { error: "invalid" };
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  // Empty or absurd input: the same generic answer, nothing recorded.
  if (!parsed.success) return { error: "invalid" };

  const request = auditRequestFromHeaders(await headers());
  const tenantId = site.tenant.tenantId;

  // A new token at every sign-in: end the session this browser had before, if any.
  const previous = await readSessionCookie();
  if (isWellFormedToken(previous)) {
    await withTenant(preSignInContext(tenantId), (tx) => deleteSessionByToken(tx, previous));
  }

  const result = await signInWithPassword({ tenantId, ...parsed.data, request });
  if (!result.ok) {
    return result.error === "rate_limited"
      ? { error: "rate_limited", retryMinutes: env().AUTH_FAILURE_WINDOW_MINUTES }
      : { error: "invalid" };
  }
  await setSessionCookie(result.token, result.expiresAt);
  redirect(STAFF_HOME);
}

/** Ends the session on the server (row deleted), clears the cookie and goes to /login. */
export async function signOut(): Promise<void> {
  const site = await getCurrentSite();
  if (site.kind === "tenant") {
    const token = await readSessionCookie();
    const session = await getSession();
    if (isWellFormedToken(token)) {
      const request = auditRequestFromHeaders(await headers());
      const tenantId = site.tenant.tenantId;
      await withTenant(session?.ctx ?? preSignInContext(tenantId), async (tx) => {
        const userId = await deleteSessionByToken(tx, token);
        if (session && userId === session.userId) await auditSignOut(session.ctx, { request }, { tx });
      });
    }
  }
  await clearSessionCookie();
  redirect(LOGIN_PATH);
}
