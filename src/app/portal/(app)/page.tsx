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
  const t = await getTranslations("portalHome");
  return { title: t("metaTitle") };
}

// Portal home (issue #44): the child switcher and the selected child's classes and next
// sessions; a student account sees itself. Every entry point checks the session itself (0007,
// issue #6). A staff session never gets here: proxy.ts answers 403 (AC8), and requirePortal()
// accepts portal sessions only. The consent screen comes first (#45, AC6); while the consent
// step is switched off the home stays the placeholder and shows no child data (flag.ts).
export default function PortalHomePage({ searchParams }: PageProps<"/portal">) {
  return (
    <Suspense>
      <PortalHome searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalHome({ searchParams }: Pick<PageProps<"/portal">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="" />;
  const requested = (await searchParams)[CHILD_PARAM];
  const data = await withTenant(anonymousContext(session.tenantId), (tx) => loadPortalTimetable(tx, session, requested));
  // AC4: a student the account may not see, in this center or another: 404, no hint.
  if (data.status === "not_found") notFound();
  return <PortalTimetableView data={data} upcoming={UPCOMING_SESSIONS} />;
}
