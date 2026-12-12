import { ArrowLeftIcon, ClipboardCheckIcon, ClipboardListIcon, NotebookPenIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { MakeupTag } from "@/components/makeup-tag";
import { TrialTag } from "@/components/trial-tag";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { withTenant } from "@/db";
import { getAttendanceWindow, type LocalMoment, type WindowState } from "@/features/attendance/service";
import { getLessonReport, type LessonReportView } from "@/features/lesson-reports/service";
import { getOwnTeacher, getSessionPage, tenantTimeZone } from "@/features/teachers/timetable";
import { mondayOf } from "@/features/classes/plan";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";
import { cn } from "@/lib/utils";

// Session page (issue #40 AC3, AC7): one of the teacher's sessions with its roster, names only
// (defaults row 23), and the attendance action (issue #41): open inside the attendance window,
// disabled before it with the time it opens (AC6), "view" after it. Another teacher's session,
// or a session of another center or branch, is a 404 with no hint it exists. Phone-first.
export default function TeacherSessionPage({ params }: PageProps<"/teacher/sessions/[sessionId]">) {
  return (
    <Suspense>
      <TeacherSession params={params} />
    </Suspense>
  );
}

async function TeacherSession({ params }: Pick<PageProps<"/teacher/sessions/[sessionId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("timetable");
  if (!(await checkPageAccess(session, "read", "teacher_timetable", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("week.title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).sessionId);
  if (!id.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const own = await getOwnTeacher(tx, session);
    if (own.status !== "ok") return { own, view: null, attendance: null, report: null };
    const timeZone = await tenantTimeZone(tx, session.tenantId);
    const view = await getSessionPage(tx, session, id.data.toLowerCase(), timeZone);
    return {
      own,
      view,
      attendance: view ? await getAttendanceWindow(tx, session, view.id) : null,
      report: view && view.status !== "cancelled" ? await getLessonReport(tx, session, view.id) : null,
    };
  });
  if (data.own.status !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("week.title")}</h1>
        {data.own.status === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherState />}
      </div>
    );
  }
  const s = data.view;
  if (!s) notFound();
  const cancelled = s.status === "cancelled";
  const canTakeAttendance = !cancelled && s.kind !== "replaced";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link
          href={`/teacher/timetable?week=${mondayOf(s.date)}`}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("session.back")}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold break-words lg:text-2xl">{s.classCode}</h1>
          {s.status !== "scheduled" && (
            <Badge variant={cancelled ? "destructive" : s.status === "taught" ? "success" : "secondary"}>{t(`status.${s.status}`)}</Badge>
          )}
          {s.kind === "substitute" && <Badge variant="warning">{t("entry.substitute")}</Badge>}
        </div>
        <p className="text-sm break-words text-muted-foreground">{s.className}</p>
        <p className={cn("font-medium tabular-nums", cancelled && "line-through")} data-testid="session-time">
          {t("session.timeLine", { weekday: t(`weekday.${s.weekday}` as never), date: formatDate(s.date), time: formatTimeRange(s.startTime, s.endTime) })}
        </p>
      </div>

      {cancelled && (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm" role="status">
          {t("session.cancelled")}
        </p>
      )}
      {s.kind === "replaced" && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm" role="status">
          {t("session.replaced")}
        </p>
      )}

      <Card data-testid="session-summary">
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("session.summary")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 text-sm min-[400px]:grid-cols-2">
            <Field label={t("session.course")} value={s.courseName ?? t("session.none")} />
            <Field label={t("session.room")} value={s.roomName ?? t("entry.noRoom")} />
            <Field label={t("session.branch")} value={s.branchName ?? t("session.none")} />
          </dl>
        </CardContent>
      </Card>

      {canTakeAttendance && data.attendance && <AttendanceAction sessionId={s.id} window={data.attendance} />}
      {data.report && <ReportAction report={data.report} />}
      {/* Class tests (#173): the class's test sheets and the score entry. */}
      <Button asChild size="lg" variant="outline" data-testid="assessments-action">
        <Link href={`/teacher/classes/${s.classId}/assessments`}>
          <ClipboardListIcon aria-hidden />
          {t("session.assessments")}
        </Link>
      </Button>

      <Card data-testid="session-roster">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h2 className="text-base font-semibold">{t("session.roster")}</h2>
          </CardTitle>
          <span className="text-sm text-muted-foreground tabular-nums">{t("session.rosterCount", { count: s.roster.length })}</span>
        </CardHeader>
        <CardContent>
          {s.roster.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("session.rosterEmpty")}</p>
          ) : (
            <ol className="flex flex-col divide-y text-sm">
              {s.roster.map((r, i) => (
                <li key={r.studentId} className="flex min-h-touch items-center gap-3 py-2" data-roster-name={r.fullName}>
                  <span className="w-6 shrink-0 text-right text-muted-foreground tabular-nums">{i + 1}</span>
                  <span className="min-w-0 break-words">
                    {r.fullName}
                    {r.tag === "trial" && <TrialTag className="ml-2 align-middle" />}
                    {r.tag === "makeup" && <MakeupTag className="ml-2 align-middle" />}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}

/** Attendance entry point (issue #41 AC6): open, not yet open (when it opens) or closed (view only). */
async function AttendanceAction({ sessionId, window }: { sessionId: string; window: { state: WindowState; opensAt: LocalMoment | null; recorded: boolean } }) {
  const t = await getTranslations("timetable.session");
  const href = `/teacher/sessions/${sessionId}/attendance`;
  if (window.state === "before") {
    return (
      <div className="flex flex-col gap-1">
        <Button type="button" size="lg" disabled aria-describedby="attendance-opens" data-testid="attendance-action">
          <ClipboardCheckIcon aria-hidden />
          {t("attendance")}
        </Button>
        <p id="attendance-opens" className="text-sm text-muted-foreground">
          {t("attendanceOpensAt", { time: window.opensAt?.time ?? "", date: window.opensAt?.date ?? "" })}
        </p>
      </div>
    );
  }
  const closed = window.state === "closed";
  return (
    <div className="flex flex-col gap-1">
      <Button asChild size="lg" variant={closed ? "outline" : "default"} data-testid="attendance-action">
        <Link href={href}>
          <ClipboardCheckIcon aria-hidden />
          {closed ? t("attendanceView") : window.recorded ? t("attendanceEdit") : t("attendance")}
        </Link>
      </Button>
      {closed && <p className="text-sm text-muted-foreground">{t("attendanceClosed")}</p>}
    </div>
  );
}

/** Lesson report entry point (issue #92): after attendance; write, edit or view. */
async function ReportAction({ report }: { report: LessonReportView }) {
  const t = await getTranslations("timetable.session");
  if (report.readOnlyReason === "not_taught") {
    return (
      <div className="flex flex-col gap-1">
        <Button type="button" size="lg" variant="outline" disabled aria-describedby="report-after-attendance" data-testid="lesson-report-action">
          <NotebookPenIcon aria-hidden />
          {t("report")}
        </Button>
        <p id="report-after-attendance" className="text-sm text-muted-foreground">
          {t("reportAfterAttendance")}
        </p>
      </div>
    );
  }
  const label = !report.canSave ? t("reportView") : report.version !== null ? t("reportEdit") : t("report");
  return (
    <Button asChild size="lg" variant={report.canSave && report.version === null ? "default" : "outline"} data-testid="lesson-report-action">
      <Link href={`/teacher/sessions/${report.session.id}/report`}>
        <NotebookPenIcon aria-hidden />
        {label}
      </Link>
    </Button>
  );
}
