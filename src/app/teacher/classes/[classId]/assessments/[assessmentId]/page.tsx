import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ScoreSheetView } from "@/components/assessments/score-sheet";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { getSheet } from "@/features/assessments/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";

// Teacher's score entry (issue #173 AC1, AC2, AC4), phone-first: one card per roster student with
// score, level and comment in one column, a sticky save button above the bottom navigation. A
// test of a class the teacher does not teach (or of another branch or center) is a 404.
export default function TeacherScoreSheetPage({ params }: PageProps<"/teacher/classes/[classId]/assessments/[assessmentId]">) {
  return (
    <Suspense>
      <TeacherScoreSheet params={params} />
    </Suspense>
  );
}

async function TeacherScoreSheet({ params }: Pick<PageProps<"/teacher/classes/[classId]/assessments/[assessmentId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("assessments");
  if (!(await checkPageAccess(session, "read", "class_assessments", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const classId = z.uuid().safeParse(p.classId);
  const sheetId = z.uuid().safeParse(p.assessmentId);
  if (!classId.success || !sheetId.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const view = await getSheet(tx, session, sheetId.data.toLowerCase());
    return { view, today: todayIn(await tenantTimeZone(tx, session.tenantId)) };
  });
  if (!data.view || data.view.cls.id !== classId.data.toLowerCase()) notFound();
  const listHref = `/teacher/classes/${data.view.cls.id}/assessments`;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link href={listHref} className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("backToList")}
        </Link>
        <h1 className="text-xl font-semibold">{t("sheet.title")}</h1>
        <p className="font-medium break-words" data-testid="score-sheet-class">
          {data.view.cls.code}
        </p>
        <p className="text-sm break-words text-muted-foreground">{data.view.cls.name}</p>
      </div>
      <ScoreSheetView view={data.view} listHref={listHref} today={data.today} aboveBottomNav />
    </div>
  );
}
