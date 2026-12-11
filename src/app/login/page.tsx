import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSession } from "@/lib/auth";
import { PORTAL_SIGN_IN_PATH, STAFF_HOME } from "@/lib/auth/config";
import {
  FORGOT_PASSWORD_PATH,
  PASSWORD_RESET_DONE_PARAM,
  PASSWORD_RESET_DONE_VALUE,
} from "@/lib/auth/password-reset/contract";
import { INVITATION_DONE_PARAM, INVITATION_DONE_VALUE } from "@/lib/auth/staff-invitation/contract";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("login");
  return { title: t("title") };
}

// Center branding comes from the request's host: render inside <Suspense> (cacheComponents).
export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <Suspense>
      <Login searchParams={searchParams} />
    </Suspense>
  );
}

async function Login({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  // Already signed in on this center: go straight to the staff home.
  if (await getSession()) redirect(STAFF_HOME);
  const [theme, t, params] = await Promise.all([getTenantTheme(), getTranslations("login"), searchParams]);
  // After a password reset (#179) the reset page sends people here with a flag, never anything personal.
  const resetDone = params[PASSWORD_RESET_DONE_PARAM] === PASSWORD_RESET_DONE_VALUE;
  // After accepting a staff invitation (#77): the same, another flag.
  const inviteDone = params[INVITATION_DONE_PARAM] === INVITATION_DONE_VALUE;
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
          {resetDone && (
            <p role="status" data-testid="login-notice" className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
              {t("notices.resetDone")}
            </p>
          )}
          {inviteDone && (
            <p role="status" data-testid="login-notice" className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
              {t("notices.invited")}
            </p>
          )}
          <LoginForm />
          <Link
            href={FORGOT_PASSWORD_PATH}
            className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4"
          >
            {t("forgotLink")}
          </Link>
          <Link
            href={PORTAL_SIGN_IN_PATH}
            className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4"
          >
            {t("portalLink")}
          </Link>
        </CardContent>
      </Card>
    </AuthShell>
  );
}
