import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { sessionCookieOptions } from "./config";

// The session cookie is set only by the sign-in Server Action and cleared only by sign-out.

export function currentCookieOptions() {
  return sessionCookieOptions(env().AUTH_INSECURE_DEV_COOKIE);
}

export async function readSessionCookie(): Promise<string | null> {
  const { name } = currentCookieOptions();
  return (await cookies()).get(name)?.value ?? null;
}

/** Server Actions only. The cookie expires with the session's absolute expiry. */
export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const { name, ...attributes } = currentCookieOptions();
  (await cookies()).set(name, token, { ...attributes, expires: expiresAt });
}

/** Server Actions only. */
export async function clearSessionCookie(): Promise<void> {
  const { name, ...attributes } = currentCookieOptions();
  (await cookies()).set(name, "", { ...attributes, maxAge: 0 });
}
