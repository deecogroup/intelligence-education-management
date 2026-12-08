import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { PortalLessonDetailView } from "@/components/portal/portal-lessons";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { loadPortalLesson } from "@/features/portal-lessons/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalLessons.tabs");
  return { title: t("lessons") };
}

// Portal lesson (issue #95 AC2, AC4, AC5): topic, what was covered and what is left, materials
// (new tab), the teacher's note, homework with due dates, and the child's attendance status
// (a child who missed it still sees it). Another family's lesson, or one outside the child's
// time in the class: 404, no hint it exists.
export default function PortalLessonPage({
  params,
  searchParams,
}: PageProps<"/portal/learning/[sessionId]">) {
  return (
    <Suspense>
      <PortalLesson params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalLesson({
  params,
  searchParams,
}: Pick<PageProps<"/portal/learning/[sessionId]">, "params" | "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  // Same placeholder as the list, so a message link never opens a 404 while the flag is off.
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="learning" />;
  const id = z.uuid().safeParse((await params).sessionId);
  if (!id.success) notFound();
  const requested = (await searchParams)[CHILD_PARAM];
  const data = await withTenant(anonymousContext(session.tenantId), (tx) =>
    loadPortalLesson(tx, session, requested, id.data.toLowerCase()),
  );
  if (!data) notFound();
  return (
    <PortalLessonDetailView
      kind={session.kind}
      child={data.child}
      siblings={data.children}
      lesson={data.lesson}
    />
  );
}
