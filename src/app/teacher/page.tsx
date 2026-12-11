import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { DayEntries } from "@/components/timetable/timetable";
import { NotTeacherState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { isoWeekday } from "@/features/classes/plan";
import { getOwnTeacher, groupByDay, listTimetableClosures, getTeacherTimetable, tenantTimeZone } from "@/features/teachers/timetable";
import { dayBounds } from "@/features/teachers/week";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";

// Teacher home "Hôm nay" (issue #40 AC1, AC4, AC5, AC8): today's sessions of the signed-in
// teacher across every branch they teach at, in time order, each with its time, class, course,
// room and branch; a tap opens the session page. Phone-first. Sales, accountant and HR have no
// teacher screens (403); the owner and branch managers are pointed to the teacher list.
export default function TeacherHomePage() {
  return (
    <Suspense>
      <TeacherHome />
    </Suspense>
  );
}

async function TeacherHome() {
  const session = await requireStaff();
  const t = await getTranslations("timetable");
  const tr = await getTranslations("payRates");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("today.title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_timetable", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const data = await withTenant(session.ctx, async (tx) => {
    const own = await getOwnTeacher(tx, session);
    if (own.status !== "ok") return { own, day: null, today: "" };
    const timeZone = await tenantTimeZone(tx, session.tenantId);
    const today = todayIn(timeZone);
    const entries = await getTeacherTimetable(tx, session, own.teacher.id, dayBounds(today, timeZone), timeZone);
    const closures = await listTimetableClosures(tx, session, own.teacher.id, today, today);
    return { own, day: groupByDay([today], entries, closures)[0], today };
  });
  if (!data.day) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        {data.own.status === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherState />}
      </div>
    );
  }
  const { day } = data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {heading}
        <p className="text-sm text-muted-foreground" data-testid="timetable-today-date">
          {t("today.date", { weekday: t(`weekday.${isoWeekday(day.date)}` as never), date: formatDate(day.date) })}
        </p>
      </div>
      {/* Closures first (if any), then today's sessions, or the empty state when there are none. */}
      {(day.closures.length > 0 || day.entries.length > 0) && (
        <DayEntries day={day} hrefFor={(e) => (e.sessionId ? `/teacher/sessions/${e.sessionId}` : null)} />
      )}
      {day.entries.length === 0 && <EmptyState title={t("today.empty")} description={t("today.emptyBody")} />}
      <Link href="/teacher/timetable" className="inline-flex min-h-touch items-center self-start text-sm text-primary-text underline underline-offset-4">
        {t("today.weekLink")}
      </Link>
      <Link href="/teacher/pay-rates" className="inline-flex min-h-touch items-center self-start text-sm text-primary-text underline underline-offset-4">
        {tr("myLink")}
      </Link>
    </div>
  );
}
