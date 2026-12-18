import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LOGIN_PATH, PORTAL_HOME } from "@/lib/auth/config";
import { getPortalSession } from "@/lib/auth/portal";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { PortalSignInForm } from "./portal-sign-in-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalSignIn");
  return { title: t("metaTitle") };
}

// Parents and students sign in with their phone number and a one-time code (issue #43).
// Phone-first. Center branding comes from the host: render inside <Suspense>.
export default function PortalSignInPage({ searchParams }: PageProps<"/portal/sign-in">) {
  return (
    <Suspense>
      <PortalSignIn searchParams={searchParams} />
    </Suspense>
  );
}

/** Notices another page sends here (codes only; the text is in messages/vi.json). */
const NOTICES = ["consent_declined", "consent_withdrawn"] as const;

async function PortalSignIn({ searchParams }: Pick<PageProps<"/portal/sign-in">, "searchParams">) {
  if (await getPortalSession()) redirect(PORTAL_HOME);
  const [theme, t, params] = await Promise.all([getTenantTheme(), getTranslations("portalSignIn"), searchParams]);
  const notice = NOTICES.find((n) => n === params.notice);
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
          {notice && (
            <p role="status" data-testid="portal-sign-in-notice" className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
              {t(`notices.${notice}`)}
            </p>
          )}
          <PortalSignInForm />
          <Link
            href={LOGIN_PATH}
            className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4"
          >
            {t("staffLink")}
          </Link>
        </CardContent>
      </Card>
    </AuthShell>
  );
}
