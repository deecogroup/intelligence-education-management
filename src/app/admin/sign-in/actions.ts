"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { signInAdmin } from "@/features/support-access/admin/sign-in";
import { setAdminCookie } from "@/lib/auth/admin/cookie";
import { requireAdminHost } from "@/lib/auth/admin/require";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { clientIpFromHeaders } from "@/lib/request/client-ip";
import { ADMIN_PATH } from "@/lib/tenancy/routes";

export type AdminSignInState = { error: "refused" | "too_many_attempts"; email: string } | undefined;

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

/** Email, password and code in one form; one answer for every failure (ADR 0027 §3). */
export async function adminSignIn(_previous: AdminSignInState, form: FormData): Promise<AdminSignInState> {
  await requireAdminHost();
  if (!(form instanceof FormData)) return { error: "refused", email: "" };
  const requestHeaders = await headers();
  const email = text(form, "email").slice(0, 254);
  if (!isSameOriginRequest(requestHeaders)) return { error: "refused", email };
  const result = await signInAdmin({
    email,
    password: text(form, "password"),
    code: text(form, "code").slice(0, 20),
    ip: clientIpFromHeaders(requestHeaders),
  });
  if (result.outcome !== "ok") return { error: result.outcome, email };
  await setAdminCookie(result.token);
  redirect(ADMIN_PATH);
}
