import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { SheetList } from "@/components/assessments/sheet-list";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { getClassForAssessments, listSheets } from "@/features/assessments/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { waitingListsEnabled } from "@/features/waiting-list/flag";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { can, checkPageAccess } from "@/lib/permissions";
import { nextLevelEnabled } from "@/features/next-level/flag";
import { ClassTabs } from "../class-detail-view";

// Class → Bài kiểm tra (issue #173 AC1, AC3, AC4): the class's test sheets, newest first, with
// "Thêm bài kiểm tra" for the owner, branch managers and a teacher of the class; the accountant and
// sales read only. HR is refused (403, audited). A class the user cannot see, or a teacher's other
// teacher's class, is a 404 with no hint it exists. The tab sits with the class's other tabs.
export default function ClassAssessmentsPage({ params }: PageProps<"/staff/classes/[classId]/assessments">) {
  return (
    <Suspense>
      <ClassAssessments params={params} />
    </Suspense>
  );
}

async function ClassAssessments({ params }: Pick<PageProps<"/staff/classes/[classId]/assessments">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("assessments");
  const tc = await getTranslations("classes");
  if (!(await checkPageAccess(session, "read", "class_assessments", undefined, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).classId);
  if (!id.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const cls = await getClassForAssessments(tx, session, id.data.toLowerCase());
    if (!cls) return null;
    return { cls, sheets: await listSheets(tx, session, cls.id), today: todayIn(await tenantTimeZone(tx, session.tenantId)) };
  });
  if (!data) notFound();
  const { cls } = data;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/classes" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {tc("detail.back")}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold lg:text-2xl">{cls.code}</h1>
        </div>
        <p className="text-sm break-words text-muted-foreground">{cls.name}</p>
      </div>
      <ClassTabs classId={cls.id} tab="assessments" tabs={["sessions", "roster", ...(waitingListsEnabled() && can(session, "read", "waiting_lists", cls.branchId) ? (["waiting"] as const) : []), ...(nextLevelEnabled() && can(session, "read", "next_level", cls.branchId) ? (["next-level"] as const) : []), "assessments"]} />
      <SheetList classId={cls.id} sheets={data.sheets} canAdd={cls.canAdd} today={data.today} entryBase={`/staff/classes/${cls.id}/assessments`} />
    </div>
  );
}
