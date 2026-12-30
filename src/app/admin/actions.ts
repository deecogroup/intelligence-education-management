"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { endAdminSession } from "@/features/support-access/admin/session";
import { clearAdminCookie } from "@/lib/auth/admin/cookie";
import { requireAdmin } from "@/lib/auth/admin/require";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { ADMIN_SIGN_IN_PATH } from "@/lib/tenancy/routes";

/** Ends the session and, with it, a running visit (ADR 0027 §5). */
export async function adminSignOut(): Promise<void> {
  const session = await requireAdmin();
  if (!isSameOriginRequest(await headers())) return;
  await endAdminSession(session);
  await clearAdminCookie();
  redirect(ADMIN_SIGN_IN_PATH);
}
