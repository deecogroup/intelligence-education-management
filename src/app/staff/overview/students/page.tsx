import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { DashboardHeader, FilterBar } from "@/components/charts/filter-bar";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { withTenant, withTenantSnapshot } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { overviewMonths, STUDENTS_PAGE, overviewPickerMonths, overviewQuery, parseOverviewParams } from "@/features/owner-overview/params";
import { buildStudentsOverview } from "@/features/owner-overview/students-model";
import { parseStudentsHidden } from "@/features/owner-overview/students-series";
import { getOverviewEarned, getOverviewGrowth, getOverviewStudents } from "@/features/owner-overview/students-service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { OwnerAlertPanel } from "@/components/owner-alerts/alert-panel";
import { loadOwnerAlertPanel } from "@/features/owner-alerts/panel";
import { OverviewTabs } from "../overview-tabs";
import { StudentsView } from "./students-view";

// Owner > Business performance > Students and growth (issue #157, architecture.md §4 "Planned: owner students and growth
// overview"): active students, new, renewals, leavers, renewal rate, length of stay and revenue per active student; leads by
// source, conversion and sales against target; the month and the last 12 months, chart-first. Owner, branch managers and
// accountants of their branches (`finance_reports`); sales, HR and teachers see a refusal (403, audited) before anything is
// looked up. Filters live in the URL (a plain GET form). No audit of views: totals only (defaults row 283); the lists behind
// the figures keep their own audit. No commission amount, rate or teacher pay is ever read onto this page.
export default function OwnerStudentsPage({ searchParams }: PageProps<"/staff/overview/students">) {
  return (
    <Suspense fallback={<StudentsSkeleton />}>
      <OwnerStudentsContent searchParams={searchParams} />
    </Suspense>
  );
}

function StudentsSkeleton() {
  const r = useTranslations("reportDashboard");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardSkeleton label={r("loading")} tiles={4} />
    </div>
  );
}

const PAGE = "mx-auto flex w-full max-w-6xl flex-col gap-3 rounded-2xl bg-muted/40 p-3 lg:gap-4 lg:p-5";

async function OwnerStudentsContent({ searchParams }: Pick<PageProps<"/staff/overview/students">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("ownerOverview");
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const todayIso = todayIn(zone);
  const currentMonth = monthOf(todayIso);
  const params = parseOverviewParams(raw, currentMonth);
  // Only the time zone is read before this check: sales, HR and teachers, and a branch named in the URL that is not the user's, are refused and audited.
  if (!(await checkPageAccess(session, "read", "finance_reports", params.branchId))) {
    return (
      <div className={PAGE}>
        <DashboardHeader title={t("title")} />
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
  const financeAllowed = new Set(allowedBranchIdsFor(session, "read", "finance_reports"));
  const q = { branchIds, month: params.month };
  // One REPEATABLE READ snapshot for earned tuition, students and growth (#603); sequential, statements share one connection.
  const [allBranches, [earned, students, growth], alerts] = await Promise.all([
    listAllowedBranches(session),
    withTenantSnapshot(session.ctx, async (tx) => {
      const e = await getOverviewEarned(tx, session.ctx, q);
      const s = await getOverviewStudents(tx, session.ctx, q);
      const g = await getOverviewGrowth(tx, session.ctx, q);
      return [e, s, g] as const;
    }),
    loadOwnerAlertPanel(session, params.branchId),
  ]);
  const hide = parseStudentsHidden(raw.hide);
  // The picker and the comparison follow the branches this user may read finance figures for.
  const pickable = allBranches.filter((b) => financeAllowed.has(b.id));
  const covered = pickable.filter((b) => branchIds.includes(b.id));
  const overview = buildStudentsOverview({ month: params.month, currentMonth, months: overviewMonths(params.month), branches: covered.map((b) => ({ id: b.id, name: b.name })), students, growth, earned });
  const tm = await getTranslations("ownerOverview.students");
  const tl = await getTranslations("leads.sources");
  const ts = await getTranslations("studentReport.reasons");
  const r = await getTranslations("reportDashboard");
  const sourceName = (s: { systemKey: string | null; name: string | null }) => s.name ?? (s.systemKey ? tl(s.systemKey as "walk_in") : "");

  return (
    <div className={PAGE}>
      <DashboardHeader title={t("title")} subtitle={tm("subtitle")} testId="students-header" />
      <OverviewTabs session={session} current="students" query={overviewQuery({ branchId: params.branchId, month: params.month === currentMonth ? null : params.month })} />
      <FilterBar
        action={STUDENTS_PAGE}
        label={r("filterLabel")}
        presets={[]}
        presetsLabel={r("presetsLabel")}
        period={{
          label: tm("filters.month"),
          name: "month",
          value: params.month,
          options: overviewPickerMonths(currentMonth).map((m) => ({ value: m, label: tm("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) }) })),
        }}
        branch={pickable.length > 1 ? { label: r("branch"), allLabel: r("allBranches"), value: params.branchId, options: pickable.map((b) => ({ id: b.id, name: b.name })) } : undefined}
        hidden={{ hide: hide.join(",") }}
        applyLabel={r("apply")}
        testId="students-filters"
      />
      {pickable.length === 1 ? (
        <p className="text-sm text-muted-foreground" data-testid="students-scope">
          {tm("scope", { branch: pickable[0].name })}
        </p>
      ) : null}
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="students-branch-problem">
          {tm("filters.branchProblem")}
        </p>
      ) : null}
      {alerts && <OwnerAlertPanel items={alerts.items} settings={alerts.settings} />}
      <StudentsView overview={overview} view={{ branchId: params.branchId, month: params.month, hide }} reasonName={(k) => ts(k)} sourceName={sourceName} />
    </div>
  );
}
