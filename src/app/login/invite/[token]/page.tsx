import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LOGIN_PATH, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/config";
import { checkInvitationToken } from "@/lib/auth/staff-invitation/service";
import { staffInvitationValidity } from "@/lib/messaging/email/template";
import { getCurrentSite } from "@/lib/tenancy/current";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { InviteForm } from "./invite-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staffInvitation");
  // The address carries a secret: no search indexing, and no Referer to anything the page
  // loads or links to (proxy.ts also sends the Referrer-Policy header).
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

// A link from a staff invitation email (issue #77, ADR 0004 §10). GET only reads the link's state
// (app_staff_invitation_check, read-only): mail scanners and chat previews fetch links, and that
// must not use one up. Only the form's POST sets the password.
export default function InvitationPage({ params }: PageProps<"/login/invite/[token]">) {
  return (
    <Suspense>
      <Invitation params={params} />
    </Suspense>
  );
}

async function Invitation({ params }: Pick<PageProps<"/login/invite/[token]">, "params">) {
  const [{ token }, site] = await Promise.all([params, getCurrentSite()]);
  if (site.kind !== "tenant") notFound();
  const [theme, t, state] = await Promise.all([
    getTenantTheme(),
    getTranslations("staffInvitation"),
    // A token of the wrong shape (a truncated link) is "invalid" without a query.
    checkInvitationToken({ tenantId: site.tenant.tenantId, token }),
  ]);
  if (state !== "valid") {
    const key = state === "used" || state === "expired" ? state : "invalid";
    return (
      <AuthShell theme={theme}>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="text-xl" data-testid="invite-state" data-state={key}>
                {t(`states.${key}.title`)}
              </h1>
            </CardTitle>
            <CardDescription>{t(`states.${key}.body`, { validity: staffInvitationValidity() })}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link href={LOGIN_PATH} className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4">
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
          <InviteForm token={token} min={PASSWORD_MIN_LENGTH} max={PASSWORD_MAX_LENGTH} />
        </CardContent>
      </Card>
    </AuthShell>
  );
}
