import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalResultsView } from "@/components/portal/portal-results";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { loadPortalResults } from "@/features/portal-results/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalResults");
  return { title: t("metaTitle") };
}

// Portal "Học tập" → Kết quả học tập (issue #174): the selected child's class test scores, levels
// and teacher comments, newest first. Every entry point checks the session itself (0007, issue #6);
// consent first (#45); child data only while that step is on. Another family's child: 404 (AC2).
export default function PortalResultsPage({ searchParams }: PageProps<"/portal/learning/results">) {
  return (
    <Suspense>
      <PortalResults searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalResults({ searchParams }: Pick<PageProps<"/portal/learning/results">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="learning" />;
  const data = await withTenant(anonymousContext(session.tenantId), async (tx) =>
    loadPortalResults(tx, session, (await searchParams)[CHILD_PARAM]),
  );
  if (data.status === "not_found") notFound();
  return <PortalResultsView data={data} />;
}
