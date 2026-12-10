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
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";

// The class's tests for a teacher (issue #173 AC1, AC4), phone-first: add a mid- or end-of-course
// test, then open it to enter scores. Reached from the teacher's session page. A class the user does
// not teach, of another branch or center, is a 404 with no hint it exists.
export default function TeacherAssessmentsPage({ params }: PageProps<"/teacher/classes/[classId]/assessments">) {
  return (
    <Suspense>
      <TeacherAssessments params={params} />
    </Suspense>
  );
}

async function TeacherAssessments({ params }: Pick<PageProps<"/teacher/classes/[classId]/assessments">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("assessments");
  const tt = await getTranslations("timetable");
  if (!(await checkPageAccess(session, "read", "class_assessments", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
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
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link href="/teacher/timetable" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {tt("session.back")}
        </Link>
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="font-medium break-words" data-testid="assessments-class">
          {data.cls.code}
        </p>
        <p className="text-sm break-words text-muted-foreground">{data.cls.name}</p>
      </div>
      <SheetList classId={data.cls.id} sheets={data.sheets} canAdd={data.cls.canAdd} today={data.today} entryBase={`/teacher/classes/${data.cls.id}/assessments`} />
    </div>
  );
}
