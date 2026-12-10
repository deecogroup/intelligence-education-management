import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSession } from "@/lib/auth";
import { STAFF_HOME } from "@/lib/auth/config";
import { passwordResetValidity } from "@/lib/messaging/email/template";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { ForgotForm } from "./forgot-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("passwordReset.forgot");
  return { title: t("metaTitle") };
}

// A signed-out staff member asks for a reset link by email (issue #179). Center branding comes
// from the request's host: render inside <Suspense> (cacheComponents).
export default function ForgotPasswordPage() {
  return (
    <Suspense>
      <Forgot />
    </Suspense>
  );
}

async function Forgot() {
  if (await getSession()) redirect(STAFF_HOME);
  const [theme, t] = await Promise.all([getTenantTheme(), getTranslations("passwordReset.forgot")]);
  return (
    <AuthShell theme={theme}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">{t("title")}</h1>
          </CardTitle>
          <CardDescription>{t("subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ForgotForm validity={passwordResetValidity()} />
        </CardContent>
      </Card>
    </AuthShell>
  );
}
