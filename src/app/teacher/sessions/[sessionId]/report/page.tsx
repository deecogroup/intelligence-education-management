import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { LessonReportFormView } from "@/components/lesson-reports/lesson-report-form";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { Badge } from "@/components/ui/badge";
import { withTenant } from "@/db";
import { getLessonReport } from "@/features/lesson-reports/service";
import { lessonSummaryAvailability } from "@/features/lesson-reports/summary";
import { getOwnTeacher } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";

// Teacher's lesson report (issue #92), phone-first: pre-filled from the session's syllabus
// lesson, one column with a sticky save button (AC1, AC7). Before attendance it says to take
// attendance first; after the window it is read-only (AC2). Another teacher's session, another
// branch's or center's: 404 (AC6).
export default function TeacherLessonReportPage({ params }: PageProps<"/teacher/sessions/[sessionId]/report">) {
  return (
    <Suspense>
      <TeacherLessonReport params={params} />
    </Suspense>
  );
}

async function TeacherLessonReport({ params }: Pick<PageProps<"/teacher/sessions/[sessionId]/report">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("lessonReport");
  const tt = await getTranslations("timetable");
  if (!(await checkPageAccess(session, "read", "teacher_timetable", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).sessionId);
  if (!id.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const own = await getOwnTeacher(tx, session);
    if (own.status !== "ok") return { own, view: null };
    return { own, view: await getLessonReport(tx, session, id.data.toLowerCase(), lessonSummaryAvailability()) };
  });
  if (data.own.status !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        {data.own.status === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherState />}
      </div>
    );
  }
  const view = data.view;
  if (!view) notFound();
  const s = view.session;
  const back = `/teacher/sessions/${s.id}`;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link href={back} className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold">{t("title")}</h1>
          {s.kind === "substitute" && <Badge variant="warning">{tt("entry.substitute")}</Badge>}
        </div>
        <p className="font-medium break-words">{s.classCode}</p>
        <p className="text-sm text-muted-foreground tabular-nums" data-testid="lesson-report-session-time">
          {tt("session.timeLine", { weekday: tt(`weekday.${s.weekday}` as never), date: formatDate(s.date), time: formatTimeRange(s.startTime, s.endTime) })}
        </p>
      </div>
      <LessonReportFormView view={view} aboveBottomNav attendanceHref={`/teacher/sessions/${s.id}/attendance`} />
    </div>
  );
}
