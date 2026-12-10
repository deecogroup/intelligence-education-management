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

// Score entry of one class test (issue #173 AC1, AC2, AC4), office screen: the owner and branch
// managers enter and correct, the accountant and sales read; a teacher of the class opens it here
// too (their phone screen is /teacher/classes/.../assessments). HR is refused (403, audited). A
// test of another branch, center or teacher is a 404 with no hint it exists.
export default function StaffScoreSheetPage({ params }: PageProps<"/staff/classes/[classId]/assessments/[assessmentId]">) {
  return (
    <Suspense>
      <StaffScoreSheet params={params} />
    </Suspense>
  );
}

async function StaffScoreSheet({ params }: Pick<PageProps<"/staff/classes/[classId]/assessments/[assessmentId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("assessments");
  if (!(await checkPageAccess(session, "read", "class_assessments", undefined, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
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
  const listHref = `/staff/classes/${data.view.cls.id}?tab=assessments`;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href={listHref} className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("backToList")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl">{t("sheet.title")}</h1>
        <p className="text-sm break-words text-muted-foreground" data-testid="score-sheet-class">
          {data.view.cls.code} · {data.view.cls.name}
        </p>
      </div>
      <ScoreSheetView view={data.view} listHref={listHref} today={data.today} />
    </div>
  );
}
