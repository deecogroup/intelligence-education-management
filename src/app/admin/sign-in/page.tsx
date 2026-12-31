import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { getAdminSession, requireAdminHost } from "@/lib/auth/admin/require";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { AdminShell } from "../_components/admin-shell";
import { AdminSignInForm } from "./sign-in-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("supportAdmin.signIn");
  return { title: t("title") };
}

export default function AdminSignInPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}

async function SignIn() {
  await requireAdminHost();
  if (await getAdminSession()) redirect(ADMIN_PATH);
  const t = await getTranslations("supportAdmin.signIn");
  return (
    <AdminShell>
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <AdminSignInForm />
      <p className="text-sm text-muted-foreground">{t("noReset")}</p>
    </AdminShell>
  );
}
