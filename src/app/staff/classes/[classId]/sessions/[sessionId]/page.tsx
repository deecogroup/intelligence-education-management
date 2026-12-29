import { ArrowLeftIcon, NotebookPenIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { AttendanceSheetView } from "@/components/attendance/attendance-sheet";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { getAttendanceSheet } from "@/features/attendance/service";
import { loadSheetExtras } from "@/features/student-fields/sheet-extras";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";
import { can } from "@/lib/permissions/map";

// A session's attendance from the class detail (issue #41 AC5, AC7), desktop-first. Sales,
// accountants and HR see the saved marks of their branches read-only, with why; the owner and
// branch managers correct them (after the teacher's window, with a reason code kept in the
// audit log). A teacher sees their own session's (and takes it here too inside the window).
// Another branch's or center's session, or a session of another class: 404. No tuition.
export default function SessionAttendancePage({ params }: PageProps<"/staff/classes/[classId]/sessions/[sessionId]">) {
  return (
    <Suspense>
      <SessionAttendance params={params} />
    </Suspense>
  );
}

async function SessionAttendance({ params }: Pick<PageProps<"/staff/classes/[classId]/sessions/[sessionId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("attendance");
  const tt = await getTranslations("timetable");
  if (!(await checkPageAccess(session, "read", "attendance", undefined, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const classId = z.uuid().safeParse(p.classId);
  const sessionId = z.uuid().safeParse(p.sessionId);
  if (!classId.success || !sessionId.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const sheet = await getAttendanceSheet(tx, session, sessionId.data.toLowerCase());
    // The center's own student fields this role may see (#172): office all, HR those marked for HR, a teacher those marked for teachers.
    return { sheet, extras: sheet && sheet.session.classId === classId.data.toLowerCase() ? await loadSheetExtras(tx, sheet.session.id) : null };
  });
  const sheet = data.sheet;
  if (!sheet || sheet.session.classId !== classId.data.toLowerCase()) notFound();
  const s = sheet.session;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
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
        <p className="font-medium tabular-nums" data-testid="attendance-session-time">
          {tt("session.timeLine", { weekday: tt(`weekday.${s.weekday}` as never), date: formatDate(s.date), time: formatTimeRange(s.startTime, s.endTime) })}
        </p>
      </div>
      {s.status !== "cancelled" && can(session, "read", "lesson_reports", s.branchId) && (
        <Button asChild variant="outline" className="h-touch self-start md:h-10" data-testid="attendance-report-link">
          <Link href={`/staff/classes/${s.classId}/sessions/${s.id}/report`}>
            <NotebookPenIcon aria-hidden />
            {t("reportLink")}
          </Link>
        </Button>
      )}
      <AttendanceSheetView sheet={sheet} extras={data.extras} />
    </div>
  );
}
