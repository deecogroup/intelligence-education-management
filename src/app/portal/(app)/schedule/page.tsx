import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalTimetableView } from "@/components/portal/portal-timetable";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { loadPortalTimetable, UPCOMING_SESSIONS } from "@/features/portal-timetable/service";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalSchedule");
  return { title: t("metaTitle") };
}

// Portal "Lịch học" (issue #44, moved here from the home by #176): the child switcher and the
// selected child's classes and next sessions; a student account sees itself. Every entry point
// checks the session itself (0007, issue #6); consent first (#45); child data only while that step
// is on (flag.ts). Another family's child: 404 (#44 AC4).
export default function PortalSchedulePage({ searchParams }: PageProps<"/portal/schedule">) {
  return (
    <Suspense>
      <PortalSchedule searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalSchedule({ searchParams }: Pick<PageProps<"/portal/schedule">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="schedule" />;
  const requested = (await searchParams)[CHILD_PARAM];
  const data = await withTenant(anonymousContext(session.tenantId), (tx) => loadPortalTimetable(tx, session, requested));
  if (data.status === "not_found") notFound();
  return <PortalTimetableView data={data} upcoming={UPCOMING_SESSIONS} />;
}
