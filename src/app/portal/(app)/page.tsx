import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PortalHomeView } from "@/components/portal/portal-home";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { loadPortalHome } from "@/features/portal-home/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalHome");
  return { title: t("metaTitle") };
}

// Portal home (issues #44, #176): a summary of the selected child (next session, newest lesson
// report, homework due this week, make-up credits and, where allowed, the balance); the full
// timetable is /portal/schedule. A student account sees itself. Every entry point checks the
// session itself (0007, issue #6). A staff session never gets here: proxy.ts answers 403, and
// requirePortal() accepts portal sessions only. The consent screen comes first (#45); while the
// consent step is switched off the home stays the placeholder and shows no child data (flag.ts).
// Server-rendered, no client data fetching.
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
  const data = await withTenant(anonymousContext(session.tenantId), (tx) => loadPortalHome(tx, session, requested));
  // A student the account may not see, in this center or another: 404, no hint (#44 AC4).
  if (data.status === "not_found") notFound();
  return <PortalHomeView data={data} />;
}
