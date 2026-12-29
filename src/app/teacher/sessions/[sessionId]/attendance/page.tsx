import { ArrowLeftIcon, ClockIcon, NotebookPenIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { AttendanceSheetView } from "@/components/attendance/attendance-sheet";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { getAttendanceSheet } from "@/features/attendance/service";
import { getOwnTeacher } from "@/features/teachers/timetable";
import { loadSheetExtras } from "@/features/student-fields/sheet-extras";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";

// Teacher's attendance sheet (issue #41), phone-first: the session's roster with four status
// buttons per student, "mark all present", an optional note and a sticky save button (AC1-AC4,
// AC8, AC9). Before the window opens it cannot be opened: the page says when it opens (AC6).
// After the window, the saved marks are shown read-only with whom to ask (AC5). Another
// teacher's session, another branch's or center's: 404 (AC7). No tuition.
export default function TeacherAttendancePage({ params }: PageProps<"/teacher/sessions/[sessionId]/attendance">) {
  return (
    <Suspense>
      <TeacherAttendance params={params} />
    </Suspense>
  );
}

async function TeacherAttendance({ params }: Pick<PageProps<"/teacher/sessions/[sessionId]/attendance">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("attendance");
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
    if (own.status !== "ok") return { own, sheet: null, extras: null };
    const sheet = await getAttendanceSheet(tx, session, id.data.toLowerCase());
    // The center's own student fields the teacher may see (#172).
    return { own, sheet, extras: sheet ? await loadSheetExtras(tx, sheet.session.id) : null };
  });
  if (data.own.status !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        {data.own.status === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherState />}
      </div>
    );
  }
  const sheet = data.sheet;
  if (!sheet) notFound();
  const s = sheet.session;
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
          {s.status === "taught" && <Badge variant="success">{tt("status.taught")}</Badge>}
          {s.kind === "substitute" && <Badge variant="warning">{tt("entry.substitute")}</Badge>}
        </div>
        <p className="font-medium break-words">{s.classCode}</p>
        <p className="text-sm text-muted-foreground tabular-nums" data-testid="attendance-session-time">
          {tt("session.timeLine", { weekday: tt(`weekday.${s.weekday}` as never), date: formatDate(s.date), time: formatTimeRange(s.startTime, s.endTime) })}
        </p>
      </div>
      {sheet.readOnlyReason === "not_open" ? (
        <EmptyState
          icon={<ClockIcon aria-hidden />}
          title={t("notOpen.title")}
          description={t("notOpen.body", { time: sheet.window.opensAt?.time ?? "", date: sheet.window.opensAt?.date ?? "" })}
          action={
            <Button asChild variant="outline" size="lg">
              <Link href={back}>{t("notOpen.back")}</Link>
            </Button>
          }
          className="text-balance"
        />
      ) : (
        <AttendanceSheetView sheet={sheet} aboveBottomNav extras={data.extras} />
      )}
      {s.status === "taught" && s.kind !== "replaced" && (
        <Button asChild variant="outline" size="lg" className="self-start" data-testid="attendance-report-link">
          <Link href={`/teacher/sessions/${s.id}/report`}>
            <NotebookPenIcon aria-hidden />
            {t("reportLink")}
          </Link>
        </Button>
      )}
    </div>
  );
}
