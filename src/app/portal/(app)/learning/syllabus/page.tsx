import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalProgressView } from "@/components/portal/portal-lessons";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { loadPortalProgress } from "@/features/portal-lessons/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalLessons.tabs");
  return { title: t("syllabus") };
}

// Portal "Học tập" → Chương trình học (issue #95 AC3): every lesson of each current class's
// course, marked done (fully covered), next or upcoming. Another family's child: 404 (AC5).
export default function PortalSyllabusPage({
  searchParams,
}: PageProps<"/portal/learning/syllabus">) {
  return (
    <Suspense>
      <PortalSyllabus searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalSyllabus({
  searchParams,
}: Pick<PageProps<"/portal/learning/syllabus">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled())
    return <SectionPlaceholder shell="portal" segment="learning" />;
  const data = await withTenant(
    anonymousContext(session.tenantId),
    async (tx) =>
      loadPortalProgress(tx, session, (await searchParams)[CHILD_PARAM]),
  );
  if (data.status === "not_found") notFound();
  return <PortalProgressView data={data} />;
}
