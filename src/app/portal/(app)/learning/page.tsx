import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalLessonsView } from "@/components/portal/portal-lessons";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import {
  loadPortalLessons,
  parseCursor,
} from "@/features/portal-lessons/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalLessons");
  return { title: t("metaTitle") };
}

// Portal "Học tập" → Bài học (issue #95 AC1): the selected child's lessons with a saved report,
// newest first, a page at a time. Consent first (#45); child data only while that step is on.
// Another family's child: 404 (AC5).
export default function PortalLearningPage({
  searchParams,
}: PageProps<"/portal/learning">) {
  return (
    <Suspense>
      <PortalLearning searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalLearning({
  searchParams,
}: Pick<PageProps<"/portal/learning">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled())
    return <SectionPlaceholder shell="portal" segment="learning" />;
  const params = await searchParams;
  const data = await withTenant(anonymousContext(session.tenantId), (tx) =>
    loadPortalLessons(
      tx,
      session,
      params[CHILD_PARAM],
      parseCursor(params.before),
    ),
  );
  if (data.status === "not_found") notFound();
  return <PortalLessonsView data={data} />;
}
