import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalAttendanceView } from "@/components/portal/portal-attendance";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { loadPortalAttendance, parseCursor } from "@/features/portal-attendance/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalAttendance");
  return { title: t("metaTitle") };
}

// Portal "Điểm danh" (issue #133 AC1, AC2): the selected child's past sessions with their
// attendance status and make-up credits, a page at a time. Every entry point checks the session
// itself (0007, issue #6); consent first (#45); child data only while that step is on.
// Another family's child: 404 (AC4).
export default function PortalAttendancePage({ searchParams }: PageProps<"/portal/attendance">) {
  return (
    <Suspense>
      <PortalAttendance searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalAttendance({ searchParams }: Pick<PageProps<"/portal/attendance">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="" />;
  const params = await searchParams;
  const data = await withTenant(anonymousContext(session.tenantId), (tx) =>
    loadPortalAttendance(tx, session, params[CHILD_PARAM], parseCursor(params.before)),
  );
  if (data.status === "not_found") notFound();
  return <PortalAttendanceView data={data} />;
}
