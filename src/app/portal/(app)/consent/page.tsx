import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { anonymousContext, withTenant } from "@/db";
import { portalConsentEnabled } from "@/features/portal-consent/flag";
import { childrenToAsk } from "@/features/portal-consent/schema";
import { portalConsentStatus } from "@/features/portal-consent/service";
import { PORTAL_HOME } from "@/lib/auth/config";
import { requirePortal } from "@/lib/auth/portal";
import { ConsentForm } from "./consent-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalConsent");
  return { title: t("metaTitle") };
}

// Portal consent screen (issue #45): shown to a parent before any child data while a linked
// child has no granted portal consent (AC1). Lists only those children, with a separate choice
// per scope (AC2). Phone-first. Behind FEATURE_PORTAL_CONSENT; placeholder wording
// (docs/content/portal-consent.md).
export default function PortalConsentPage() {
  return (
    <Suspense>
      <PortalConsent />
    </Suspense>
  );
}

async function PortalConsent() {
  const session = await requirePortal();
  if (!portalConsentEnabled()) notFound();
  const children =
    session.kind === "guardian"
      ? await withTenant(anonymousContext(session.tenantId), (tx) => portalConsentStatus(tx, session.portalAccountId))
      : [];
  const ask = childrenToAsk(children);
  // AC6: nothing to ask (all granted, or a student account): straight to the portal.
  if (ask.length === 0) redirect(PORTAL_HOME);
  const t = await getTranslations("portalConsent");
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("title")}</h1>
      <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" data-testid="consent-placeholder">
        {t("placeholderNotice")}
      </p>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <ConsentForm items={ask.map((c) => ({ studentId: c.studentId, fullName: c.fullName }))} />
    </div>
  );
}
