"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { completeSetup, type SetupSecret } from "@/features/support-access/admin/setup";
import { requireAdminHost } from "@/lib/auth/admin/require";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { ADMIN_SIGN_IN_PATH } from "@/lib/tenancy/routes";

export type AdminSetupState = { secret: SetupSecret; error?: "password" | "code" } | { expired: true };

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

/** Public on purpose: the link's token is the credential, once. The previous state is not trusted. */
export async function completeAdminSetup(previous: AdminSetupState, form: FormData): Promise<AdminSetupState> {
  await requireAdminHost();
  if (!(form instanceof FormData) || !isSameOriginRequest(await headers())) return { expired: true };
  const t = await getTranslations("supportAdmin");
  const result = await completeSetup(
    { token: text(form, "token"), sealed: text(form, "sealed"), password: text(form, "password"), code: text(form, "code").slice(0, 20) },
    t("title"),
  );
  if (result.outcome === "expired") return { expired: true };
  if (result.outcome === "password" || result.outcome === "code") return { secret: result.secret, error: result.outcome };
  redirect(ADMIN_SIGN_IN_PATH);
}
