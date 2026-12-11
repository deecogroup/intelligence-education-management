import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { UserRoundXIcon } from "lucide-react";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { EmptyState } from "@/components/ui/empty-state";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { REASON_NOTE_MAX } from "@/features/portal-absence/schema";
import { loadPortalAbsenceForm } from "@/features/portal-absence/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";
import { AbsenceForm } from "./absence-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalAbsence");
  return { title: t("metaTitle") };
}

// Portal "Báo vắng" (issue #97): a parent picks a child (switcher when several, AC1), the dates
// and a reason, sees the sessions that would be missed (AC2), and sends the report (AC3); a
// student account reports for itself (AC5). Phone-first, one column (AC6). Consent first (#45);
// child data only while that step is on (portal-timetable/flag.ts). Another family's child: 404.
export default function PortalAbsencePage({ searchParams }: PageProps<"/portal/absence">) {
  return (
    <Suspense>
      <PortalAbsence searchParams={searchParams} />
    </Suspense>
  );
}

async function PortalAbsence({ searchParams }: Pick<PageProps<"/portal/absence">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="absence" />;
  const requested = (await searchParams)[CHILD_PARAM];
  const data = await withTenant(anonymousContext(session.tenantId), (tx) => loadPortalAbsenceForm(tx, session, requested));
  if (data.status === "not_found") notFound();
  const t = await getTranslations("portalAbsence");
  const self = data.kind === "student";
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{self ? t("introSelf") : t("introChild")}</p>
        {data.showSwitcher && data.child ? (
          <ChildSwitcher
            label={t("switcherLabel")}
            items={data.children.map((c) => ({ id: c.studentId, name: c.fullName }))}
            value={data.child.studentId}
          />
        ) : data.child && !self ? (
          <p className="text-sm font-medium break-words" data-testid="absence-child">
            {t("child", { name: data.child.fullName })}
          </p>
        ) : null}
      </div>
      {data.child ? (
        // Keyed by child: switching children starts a fresh form.
        <AbsenceForm
          key={data.child.studentId}
          studentId={data.child.studentId}
          childName={data.child.fullName}
          self={self}
          today={data.today}
          noteMax={REASON_NOTE_MAX}
        />
      ) : (
        <NoChildren />
      )}
    </div>
  );
}

async function NoChildren() {
  const t = await getTranslations("portalHome.noChildren");
  return <EmptyState icon={<UserRoundXIcon aria-hidden />} title={t("title")} description={t("body")} />;
}
