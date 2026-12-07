import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSession } from "@/lib/auth";
import { PORTAL_SIGN_IN_PATH, STAFF_HOME } from "@/lib/auth/config";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("login");
  return { title: t("title") };
}

// Center branding comes from the request's host: render inside <Suspense> (cacheComponents).
export default function LoginPage() {
  return (
    <Suspense>
      <Login />
    </Suspense>
  );
}

async function Login() {
  // Already signed in on this center: go straight to the staff home.
  if (await getSession()) redirect(STAFF_HOME);
  const [theme, t] = await Promise.all([getTenantTheme(), getTranslations("login")]);
  return (
    <AuthShell theme={theme}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">{t("title")}</h1>
          </CardTitle>
          <CardDescription>{t("subtitle")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <LoginForm />
          <Link
            href={PORTAL_SIGN_IN_PATH}
            className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline-offset-4 hover:underline"
          >
            {t("portalLink")}
          </Link>
        </CardContent>
      </Card>
    </AuthShell>
  );
}
