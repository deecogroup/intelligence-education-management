import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { adminCookieOptions } from "./cookie-config";

const options = () => adminCookieOptions(env().AUTH_INSECURE_DEV_COOKIE);

export async function readAdminCookie(): Promise<string | null> {
  return (await cookies()).get(options().name)?.value ?? null;
}

/** Server Actions only. */
export async function setAdminCookie(token: string): Promise<void> {
  const { name, ...attributes } = options();
  (await cookies()).set(name, token, attributes);
}

/** Server Actions only. */
export async function clearAdminCookie(): Promise<void> {
  const { name, ...attributes } = options();
  (await cookies()).set(name, "", { ...attributes, maxAge: 0 });
}
