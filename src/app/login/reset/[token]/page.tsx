import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FORGOT_PASSWORD_PATH } from "@/lib/auth/password-reset/contract";
import { LOGIN_PATH, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/config";
import { checkPasswordResetToken } from "@/lib/auth/password-reset/service";
import { passwordResetValidity } from "@/lib/messaging/email/template";
import { getCurrentSite } from "@/lib/tenancy/current";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { ResetForm } from "./reset-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("passwordReset.reset");
  // The address carries a secret: no search indexing, and no Referer to anything the page
  // loads or links to (proxy.ts also sends the Referrer-Policy header).
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

// A link from a password reset email (issue #179, ADR 0004 §9). GET only reads the link's state
// (app_password_reset_check, read-only): mail scanners and chat previews fetch links, and that
// must not use one up. Only the form's POST sets the password.
export default function ResetPasswordPage({ params }: PageProps<"/login/reset/[token]">) {
  return (
    <Suspense>
      <Reset params={params} />
    </Suspense>
  );
}

async function Reset({ params }: Pick<PageProps<"/login/reset/[token]">, "params">) {
  const [{ token }, site] = await Promise.all([params, getCurrentSite()]);
  if (site.kind !== "tenant") notFound();
  const [theme, t, state] = await Promise.all([
    getTenantTheme(),
    getTranslations("passwordReset.reset"),
    // A token of the wrong shape (a truncated link) is "invalid" without a query.
    checkPasswordResetToken({ tenantId: site.tenant.tenantId, token }),
  ]);
  const validity = passwordResetValidity();
  const linkClass = "min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4";
  if (state !== "valid") {
    const key = state === "used" || state === "expired" ? state : "invalid";
    return (
      <AuthShell theme={theme}>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="text-xl" data-testid="reset-state" data-state={key}>
                {t(`states.${key}.title`)}
              </h1>
            </CardTitle>
            <CardDescription>{t(`states.${key}.body`, { validity })}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Link href={FORGOT_PASSWORD_PATH} className={linkClass}>
              {t("requestNew")}
            </Link>
            <Link href={LOGIN_PATH} className={linkClass}>
              {t("backToSignIn")}
            </Link>
          </CardContent>
        </Card>
      </AuthShell>
    );
  }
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
          <ResetForm token={token} min={PASSWORD_MIN_LENGTH} max={PASSWORD_MAX_LENGTH} />
        </CardContent>
      </Card>
    </AuthShell>
  );
}
