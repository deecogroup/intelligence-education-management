import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { WeekDays, WeekNav } from "@/components/timetable/timetable";
import { NotTeacherState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { withTenant } from "@/db";
import { listOwnMakeupBookings } from "@/features/makeup-credits/scheduling";
import { makeupSchedulingEnabled } from "@/features/makeup-credits/scheduling-flag";
import { getOwnTeacher, getTimetableWeek, tenantTimeZone } from "@/features/teachers/timetable";
import { timetableWeek } from "@/features/teachers/week";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { MakeupBookings } from "./makeup-bookings";

// Teacher week timetable (issue #40 AC2, AC4, AC5, AC8): Monday to Sunday of the current week
// in the center's time zone, `?week=YYYY-MM-DD` for another week (previous / next links), every
// branch in one list with its label, closures by name, cancelled sessions marked. Phone-first.
export default function TeacherTimetablePage({ searchParams }: PageProps<"/teacher/timetable">) {
  return (
    <Suspense>
      <TeacherTimetable searchParams={searchParams} />
    </Suspense>
  );
}

async function TeacherTimetable({ searchParams }: Pick<PageProps<"/teacher/timetable">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("timetable");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("week.title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_timetable", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const param = (await searchParams).week;
  const data = await withTenant(session.ctx, async (tx) => {
    const own = await getOwnTeacher(tx, session);
    if (own.status !== "ok") return { own, view: null, timeZone: "" };
    const timeZone = await tenantTimeZone(tx, session.tenantId);
    const week = timetableWeek(param, timeZone);
    const makeups = makeupSchedulingEnabled() ? await listOwnMakeupBookings(tx, session, week) : [];
    return { own, timeZone, view: { week, days: await getTimetableWeek(tx, session, own.teacher.id, week, timeZone), makeups } };
  });
  if (!data.view) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        {data.own.status === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherState />}
      </div>
    );
  }
  const { week, days, makeups } = data.view;
  return (
    <div className="flex flex-col gap-4">
      {heading}
      <WeekNav week={week} basePath="/teacher/timetable" />
      <WeekDays days={days} today={week.today} hrefFor={(e) => (e.sessionId ? `/teacher/sessions/${e.sessionId}` : null)} />
      {makeups.length > 0 && <MakeupBookings items={makeups} timeZone={data.timeZone} />}
    </div>
  );
}
