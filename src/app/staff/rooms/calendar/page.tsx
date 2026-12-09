import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { getRoomCalendar } from "@/features/room-bookings/service";
import { listTeacherChoices } from "@/features/teachers/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { timetableWeek } from "@/features/teachers/week";
import { requireStaff } from "@/lib/auth";
import { can } from "@/lib/permissions/map";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { RoomCalendarView } from "./calendar-view";

// Room calendar and bookings (issue #107). Office screen, desktop-first (a rooms by days grid),
// a stacked list per day at 375 px. Every staff role reads the rooms of its branches; a teacher
// only their own sessions and bookings; owner, branch managers and sales book, move and cancel.
// The branch is `?branch=` (one of the switcher's branches), the week `?week=` (any local date).
export default function RoomCalendarPage({ searchParams }: PageProps<"/staff/rooms/calendar">) {
  return (
    <Suspense>
      <RoomCalendarPageContent searchParams={searchParams} />
    </Suspense>
  );
}

async function RoomCalendarPageContent({ searchParams }: Pick<PageProps<"/staff/rooms/calendar">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("roomCalendar");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "room_bookings", undefined, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const params = await searchParams;
  const scope = await getBranchScope();
  const branches = (await listAllowedBranches(session)).filter((b) => scope.branchIds.includes(b.id));
  const asked = z.uuid().safeParse(Array.isArray(params.branch) ? params.branch[0] : params.branch);
  const branchId = branches.find((b) => asked.success && b.id === asked.data.toLowerCase())?.id ?? branches[0]?.id;
  const writable = new Set(allowedBranchIdsFor(session, "write", "room_bookings"));

  const data = branchId
    ? await withTenant(session.ctx, async (tx) => {
        const timeZone = await tenantTimeZone(tx, session.tenantId);
        const week = timetableWeek(params.week, timeZone);
        const calendar = await getRoomCalendar(tx, session, { branchId, weekStart: week.start });
        const teachers = can(session, "write", "room_bookings", branchId) ? await listTeacherChoices(tx, session, branchId) : [];
        return { timeZone, week, calendar, teachers };
      })
    : null;
  const calendar = data?.calendar.ok ? data.calendar.data : null;
  const week = data?.week;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {calendar && week && data ? (
        <RoomCalendarView
          calendar={calendar}
          branches={branches}
          timeZone={data.timeZone}
          week={{ start: week.start, end: week.end, previous: week.previous, next: week.next, today: week.today, isCurrent: week.isCurrent, days: week.days }}
          teachers={data.teachers.map((x) => ({ id: x.id, fullName: x.fullName }))}
          canBook={writable.has(calendar.branchId)}
          teacherView={session.role === "teacher"}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("empty.title")}.{" "}
          <Link href="/staff/rooms" className="underline underline-offset-4">
            {t("empty.link")}
          </Link>
        </p>
      )}
    </div>
  );
}
