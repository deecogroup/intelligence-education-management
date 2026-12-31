import "server-only";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { adminSession, type AdminSession } from "@/features/support-access/admin/session";
import { getCurrentSite } from "@/lib/tenancy/current";
import { ADMIN_SIGN_IN_PATH } from "@/lib/tenancy/routes";
import { readAdminCookie } from "./cookie";

/**
 * Every admin page and Server Action checks the host itself (ADR 0027 §4): a Server Action can be
 * posted to any page of any host by its id, so the proxy's path rules do not protect it. "Not found"
 * on every other host, and on this one while the feature is off. Call it first; pages and actions that
 * need a signed-in support person call requireAdmin() instead.
 */
export const requireAdminHost = cache(async (): Promise<void> => {
  if ((await getCurrentSite()).kind !== "admin") notFound();
});

/** The signed-in support person, or null. Call requireAdminHost() first. Renews the idle time. */
export const getAdminSession = cache(async (): Promise<AdminSession | null> => adminSession(await readAdminCookie()));

/** requireAdminHost() and a live session; without one, to the sign-in page. */
export const requireAdmin = cache(async (): Promise<AdminSession> => {
  await requireAdminHost();
  const session = await getAdminSession();
  if (!session) redirect(ADMIN_SIGN_IN_PATH);
  return session;
});
