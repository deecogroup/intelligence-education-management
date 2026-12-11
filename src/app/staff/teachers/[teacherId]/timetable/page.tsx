import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { WeekDays, WeekNav } from "@/components/timetable/timetable";
import { withTenant } from "@/db";
import { getTimetableTeacher, getTimetableWeek, tenantTimeZone } from "@/features/teachers/timetable";
import { timetableWeek } from "@/features/teachers/week";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";

// A teacher's timetable for the owner and branch managers (issue #40 AC7): the same week view as
// the teacher's own, for any teacher of the user's branches (home branch or a branch taught at;
// anyone else is a 404). Sessions at the user's branches show their details and open the class;
// sessions elsewhere show only as "Bận" (app_teacher_timetable, class_session policies). Sales,
// accountant and HR are refused (403, audited); a teacher sees only their own (others: 404).
// Office screen, desktop-first, usable at 375 px. No pay data.
export default function StaffTeacherTimetablePage({ params, searchParams }: PageProps<"/staff/teachers/[teacherId]/timetable">) {
  return (
    <Suspense>
      <StaffTeacherTimetable params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function StaffTeacherTimetable({ params, searchParams }: Pick<PageProps<"/staff/teachers/[teacherId]/timetable">, "params" | "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("timetable");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("staff.title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_timetable", undefined, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).teacherId);
  if (!id.success) notFound();
  const param = (await searchParams).week;
  const data = await withTenant(session.ctx, async (tx) => {
    const teacher = await getTimetableTeacher(tx, session, id.data.toLowerCase());
    if (!teacher) return null;
    const timeZone = await tenantTimeZone(tx, session.tenantId);
    const week = timetableWeek(param, timeZone);
    return { teacher, week, days: await getTimetableWeek(tx, session, teacher.id, week, timeZone) };
  });
  if (!data) notFound();
  const { teacher, week, days } = data;
  const base = `/staff/teachers/${teacher.id}/timetable`;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href="/staff/teachers"
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("staff.back")}
        </Link>
        {heading}
        <p className="font-medium" data-testid="timetable-teacher">
          {t("staff.teacher", { name: teacher.fullName })}
        </p>
        {session.role !== "teacher" && (
          <p className="text-sm text-muted-foreground">{session.role === "owner" ? t("staff.noteOwner") : t("staff.note")}</p>
        )}
      </div>
      <WeekNav week={week} basePath={base} />
      <WeekDays days={days} today={week.today} hrefFor={(e) =>
          session.role === "teacher" ? (e.sessionId ? `/teacher/sessions/${e.sessionId}` : null) : e.classId ? `/staff/classes/${e.classId}` : null
        } />
    </div>
  );
}
