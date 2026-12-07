import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { portalCookieOptions } from "../config";

// The portal session cookie (ADR 0010): set only by the code check, cleared only by sign-out.

function options() {
  return portalCookieOptions(env().AUTH_INSECURE_DEV_COOKIE);
}

export function portalCookieName(): string {
  return options().name;
}

export async function readPortalCookie(): Promise<string | null> {
  return (await cookies()).get(options().name)?.value ?? null;
}

export async function setPortalCookie(token: string, expiresAt: Date): Promise<void> {
  const { name, ...attributes } = options();
  (await cookies()).set(name, token, { ...attributes, expires: expiresAt });
}

export async function clearPortalCookie(): Promise<void> {
  const { name, ...attributes } = options();
  (await cookies()).set(name, "", { ...attributes, maxAge: 0 });
}
