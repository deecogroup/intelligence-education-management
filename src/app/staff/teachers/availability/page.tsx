import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { teacherAvailabilityEnabled } from "@/features/availability/flag";
import { getAvailabilityGrid } from "@/features/availability/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { timetableWeek } from "@/features/teachers/week";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { AvailabilityGridView } from "./availability-grid";

// Teacher availability, week grid of a branch (issue #103 AC3, AC5). Desktop-first office screen,
// a card per teacher at 375 px. The owner, branch managers, HR, accountants and sales read the
// branches they hold (a teacher is refused: their own week is the editor); editing is one click
// away, on the teacher. The branch is `?branch=` (one of the switcher's branches), the week
// `?week=` (any local date). Behind FEATURE_TEACHER_AVAILABILITY.
export default function TeacherAvailabilityGridPage({ searchParams }: PageProps<"/staff/teachers/availability">) {
  return (
    <Suspense>
      <TeacherAvailabilityGrid searchParams={searchParams} />
    </Suspense>
  );
}

async function TeacherAvailabilityGrid({ searchParams }: Pick<PageProps<"/staff/teachers/availability">, "searchParams">) {
  const session = await requireStaff();
  if (!teacherAvailabilityEnabled()) notFound();
  const t = await getTranslations("availability");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  // No `ownRows`: a teacher's `own` scope is refused here (403, audited).
  if (!(await checkPageAccess(session, "read", "teacher_availability"))) {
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
  const data = branchId
    ? await withTenant(session.ctx, async (tx) => {
        const grid = await getAvailabilityGrid({ tx }, session, { branchId, week: Array.isArray(params.week) ? params.week[0] : params.week });
        return grid.ok ? { grid: grid.data, week: timetableWeek(grid.data.weekStart, await tenantTimeZone(tx, session.tenantId)) } : null;
      })
    : null;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {data && branchId ? (
        <AvailabilityGridView
          grid={data.grid}
          week={data.week}
          branchName={branches.find((b) => b.id === branchId)?.name ?? ""}
          branches={branches.map((b) => ({ id: b.id, name: b.name }))}
          basePath={`/staff/teachers/availability?branch=${branchId}`}
        />
      ) : (
        <EmptyState title={t("grid.noBranch")} />
      )}
    </div>
  );
}
