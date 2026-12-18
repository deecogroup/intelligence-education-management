import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ChevronLeftIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { anonymousContext, withTenant } from "@/db";
import { consentWithdrawalEnabled } from "@/features/consent-withdrawal/flag";
import { getConsentSettings } from "@/features/consent-withdrawal/service";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requirePortal } from "@/lib/auth/portal";
import { formatDate, todayIn } from "@/lib/format/date";
import { ConsentSettings, type ChildView } from "./consent-settings";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalConsentSettings");
  return { title: t("metaTitle") };
}

// Portal "Cài đặt đồng ý" (issue #175, ADR 0010 §5): a parent (per child) or an adult student
// withdraws or grants again the messages and portal consent; data use is shown read only. Lists
// only the signed-in account's own children and ignores `?child=`. Behind FEATURE_CONSENT_WITHDRAWAL.
export default function PortalConsentSettingsPage() {
  return (
    <Suspense>
      <PortalConsentSettings />
    </Suspense>
  );
}

async function PortalConsentSettings() {
  const session = await requirePortal();
  if (!consentWithdrawalEnabled()) notFound();
  await requirePortalConsent(session);
  const ctx = anonymousContext(session.tenantId);
  const { children, zone } = await withTenant(ctx, async (tx) => ({
    children: await getConsentSettings(tx, session),
    zone: await tenantTimeZone(tx, session.tenantId),
  }));
  const t = await getTranslations("portalConsentSettings");
  const day = (iso: string | null) => (iso ? formatDate(todayIn(zone, new Date(iso))) : null);
  const views: ChildView[] = children.map((c) => ({
    studentId: c.studentId,
    fullName: c.fullName,
    isSelf: c.isSelf,
    isAdult: c.isAdult,
    canChange: c.canChange,
    visible: c.visible,
    scopes: {
      messages: { decision: c.scopes.messages.decision, date: day(c.scopes.messages.decidedAt) },
      portal: { decision: c.scopes.portal.decision, date: day(c.scopes.portal.decidedAt) },
      data_use: { decision: c.scopes.data_use.decision, date: day(c.scopes.data_use.decidedAt) },
    },
  }));
  const selfView = session.kind === "student";
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <Link href="/portal/more" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-primary-text">
        <ChevronLeftIcon aria-hidden className="size-4" />
        {t("back")}
      </Link>
      <h1 className="text-xl font-semibold" data-testid="consent-settings-title">
        {t("title")}
      </h1>
      <p className="text-sm text-muted-foreground">{t(selfView ? "introStudent" : "introParent")}</p>
      {selfView && views.some((v) => v.isAdult || v.isSelf) && (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="consent-adult-you">
          {t("adultYou")} {t("adultYouParents")}
        </p>
      )}
      {views.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : <ConsentSettings items={views} />}
    </div>
  );
}
