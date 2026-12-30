import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { zaloLinkingEnabled } from "@/features/zalo-linking/flag";
import { simulatorOpen } from "@/lib/messaging/inbound/simulator";
import { getZaloAccountId } from "@/lib/messaging/zalo-link/links";
import { getCurrentSite } from "@/lib/tenancy/current";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { ZaloLanding } from "./zalo-landing";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("zaloPage");
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

// The page behind the QR code of a staff member and the link of an invitation (#137, ADR 0029 §2). Public and
// phone first. The code is behind `#`, so it never reaches the server: opening the page uses nothing up and the
// page cannot test codes. It names no parent or child.
export default function ZaloPage() {
  return (
    <Suspense>
      <ZaloContent />
    </Suspense>
  );
}

async function ZaloContent() {
  const site = await getCurrentSite();
  // proxy.ts already answers 404 for the root domain and, with the switch off, for this path.
  if (site.kind !== "tenant" || !zaloLinkingEnabled()) notFound();
  const theme = await getTenantTheme();
  const accountId = await getZaloAccountId(site.tenant.tenantId);
  return (
    <AuthShell theme={theme}>
      <ZaloLanding centerName={site.tenant.name} accountId={accountId} testMode={accountId === null && simulatorOpen()} />
    </AuthShell>
  );
}
