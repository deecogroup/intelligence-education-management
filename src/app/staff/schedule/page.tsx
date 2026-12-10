import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { withTenant } from "@/db";
import { listClassFormOptions } from "@/features/classes/service";
import { sessionChangesEnabled } from "@/features/classes/session-changes-flag";
import { parseCalendarView } from "@/features/schedule/calendar-rules";
import { getWeeklyCalendar } from "@/features/schedule/calendar";
import { weeklyCalendarEnabled } from "@/features/schedule/flag";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { timetableWeek } from "@/features/teachers/week";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { WeeklyCalendarView } from "./calendar-view";

// Weekly calendar of a branch by room, teacher or class (issue #140). Office screen, desktop-first
// (lines by days grid), a day-by-day list at 375 px. Owner, branch managers, sales, accountants
// and HR read the branches they hold; a teacher is refused (their own week is the timetable).
// Planners (owner, branch managers, sales) open the session editor (#101) from a session; the others
// a read-only detail. `?branch=` is one of the switcher's branches, `?view=` room | teacher | class,
// `?week=` any local date. Behind FEATURE_WEEKLY_CALENDAR (off: the section placeholder, as before).
export default function WeeklyCalendarPage({ searchParams }: PageProps<"/staff/schedule">) {
  return (
    <Suspense>
      <WeeklyCalendarPageContent searchParams={searchParams} />
    </Suspense>
  );
}

async function WeeklyCalendarPageContent({ searchParams }: Pick<PageProps<"/staff/schedule">, "searchParams">) {
  const session = await requireStaff();
  if (!weeklyCalendarEnabled()) {
    if (!(await checkPageAccess(session, "read", "schedule_calendar"))) return <ForbiddenState />;
    return <SectionPlaceholder shell="staff" segment="schedule" />;
  }
  const t = await getTranslations("weeklyCalendar");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "schedule_calendar"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const params = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const scope = await getBranchScope();
  const branches = (await listAllowedBranches(session)).filter((b) => scope.branchIds.includes(b.id));
  const asked = z.uuid().safeParse(first(params.branch));
  const branchId = branches.find((b) => asked.success && b.id === asked.data.toLowerCase())?.id ?? branches[0]?.id;
  const view = parseCalendarView(params.view);

  const data = branchId
    ? await withTenant(session.ctx, async (tx) => {
        const week = timetableWeek(params.week, await tenantTimeZone(tx, session.tenantId));
        const calendar = await getWeeklyCalendar(tx, session, { branchId, weekStart: week.start, view });
        if (!calendar.ok) return null;
        // The session editor (#101): planners of the branch, feature on.
        let editor: { teachers: { id: string; fullName: string }[]; rooms: { id: string; name: string }[] } | null = null;
        if (calendar.data.canPlan && sessionChangesEnabled()) {
          const [opts] = await listClassFormOptions(tx, session, [branchId]);
          editor = { teachers: opts?.teachers ?? [], rooms: (opts?.rooms ?? []).map((r) => ({ id: r.id, name: r.name })) };
        }
        return { week, calendar: calendar.data, editor };
      })
    : null;
  if (branchId && !data) notFound();

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {data ? (
        <WeeklyCalendarView
          calendar={data.calendar}
          branches={branches.map((b) => ({ id: b.id, name: b.name }))}
          week={{ start: data.week.start, end: data.week.end, previous: data.week.previous, next: data.week.next, today: data.week.today, isCurrent: data.week.isCurrent, days: data.week.days, from: data.week.from, to: data.week.to }}
          editor={data.editor}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{t("noBranch")}</p>
      )}
    </div>
  );
}
