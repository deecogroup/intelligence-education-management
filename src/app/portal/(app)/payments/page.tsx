import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalPaymentsView } from "@/components/portal/portal-payments";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { loadPortalPayments } from "@/features/portal-payments/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalPayments");
  return { title: t("metaTitle") };
}

// Portal "Học phí" (issue #132): the selected child's tuition per enrolment, the instalments and
// the payments with receipt links. Every entry point checks the session itself (0007, issue #6);
// consent first (#45); child data only while that step is on. Another family's child, or a
// student account while the center hides payments from students (defaults row 31): 404 (AC3, AC4).
export default function PortalPaymentsPage({ searchParams }: PageProps<"/portal/payments">) {
  return (
    <Suspense>
      <PortalPayments searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalPayments({ searchParams }: Pick<PageProps<"/portal/payments">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="payments" />;
  const params = await searchParams;
  const data = await withTenant(anonymousContext(session.tenantId), (tx) => loadPortalPayments(tx, session, params[CHILD_PARAM]));
  if (data.status === "not_found") notFound();
  return <PortalPaymentsView data={data} />;
}
