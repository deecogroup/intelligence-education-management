import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { LessonReportFormView } from "@/components/lesson-reports/lesson-report-form";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { withTenant } from "@/db";
import { getLessonReport } from "@/features/lesson-reports/service";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";

// A session's lesson report from the class detail (issue #92), desktop-first. The owner and
// branch managers correct it (after the teacher's window with a reason code kept in the audit
// log); sales and accountants read it; HR is refused (403, AC6). A teacher sees their own
// session's. Another branch's or center's session, or a session of another class: 404.
export default function SessionLessonReportPage({ params }: PageProps<"/staff/classes/[classId]/sessions/[sessionId]/report">) {
  return (
    <Suspense>
      <SessionLessonReport params={params} />
    </Suspense>
  );
}

async function SessionLessonReport({ params }: Pick<PageProps<"/staff/classes/[classId]/sessions/[sessionId]/report">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("lessonReport");
  const tt = await getTranslations("timetable");
  if (!(await checkPageAccess(session, "read", "lesson_reports", undefined, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const classId = z.uuid().safeParse(p.classId);
  const sessionId = z.uuid().safeParse(p.sessionId);
  if (!classId.success || !sessionId.success) notFound();
  const view = await withTenant(session.ctx, (tx) => getLessonReport(tx, session, sessionId.data.toLowerCase()));
  if (!view || view.session.classId !== classId.data.toLowerCase()) notFound();
  const s = view.session;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href={`/staff/classes/${s.classId}`}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("staffBack", { code: s.classCode })}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
          <Badge variant={s.status === "taught" ? "success" : s.status === "cancelled" ? "destructive" : "secondary"}>{tt(`status.${s.status}`)}</Badge>
        </div>
        <p className="break-words text-muted-foreground">{t("staffSubtitle", { code: s.classCode, name: s.className })}</p>
        <p className="font-medium tabular-nums" data-testid="lesson-report-session-time">
          {tt("session.timeLine", { weekday: tt(`weekday.${s.weekday}` as never), date: formatDate(s.date), time: formatTimeRange(s.startTime, s.endTime) })}
        </p>
      </div>
      <LessonReportFormView view={view} attendanceHref={`/staff/classes/${s.classId}/sessions/${s.id}`} />
    </div>
  );
}
