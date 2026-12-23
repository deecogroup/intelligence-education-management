import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { DashboardHeader, FilterBar } from "@/components/charts/filter-bar";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { withTenant, withTenantSnapshot } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { overviewMonths, overviewPickerMonths, overviewQuery, parseOverviewParams, TEACHING_PAGE } from "@/features/owner-overview/params";
import { buildTeachingOverview } from "@/features/owner-overview/teaching-model";
import { getOverviewParents, getOverviewTeaching } from "@/features/owner-overview/teaching-service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { OwnerAlertPanel } from "@/components/owner-alerts/alert-panel";
import { loadOwnerAlertPanel } from "@/features/owner-alerts/panel";
import { OverviewTabs } from "../overview-tabs";
import { TeachingView } from "./teaching-view";

// Owner > Business performance > Teaching and parents (issue #158, architecture.md §4 "Planned: owner teaching and parent figures"):
// fill rate, room usage, attendance, cancelled and substituted sessions, same-day lesson reports and make-up credits; portal
// sign-ins and consent recorded; the month and the last 12 months, chart-first. Owner, branch managers and accountants of their
// branches (`finance_reports`); sales, HR and teachers see a refusal (403, audited) before anything is looked up. Filters live in the
// URL (a plain GET form). No audit of views: counts only; the lists behind the figures that name students keep their own audit.
// No tuition amount, teacher pay, pay rate or commission is ever read onto this page.
export default function OwnerTeachingPage({ searchParams }: PageProps<"/staff/overview/teaching">) {
  return (
    <Suspense fallback={<TeachingSkeleton />}>
      <OwnerTeachingContent searchParams={searchParams} />
    </Suspense>
  );
}

function TeachingSkeleton() {
  const r = useTranslations("reportDashboard");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardSkeleton label={r("loading")} tiles={4} />
    </div>
  );
}

const PAGE = "mx-auto flex w-full max-w-6xl flex-col gap-3 rounded-2xl bg-muted/40 p-3 lg:gap-4 lg:p-5";

async function OwnerTeachingContent({ searchParams }: Pick<PageProps<"/staff/overview/teaching">, "searchParams">) {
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
  // One REPEATABLE READ snapshot for the teaching and parent figures (#603); each read is a fixed number of grouped queries.
  // The owner alerts panel (#161, behind FEATURE_OWNER_ALERTS) sits at the top of every overview section page.
  const [allBranches, [teaching, parents], alerts] = await Promise.all([
    listAllowedBranches(session),
    withTenantSnapshot(session.ctx, async (tx) => {
      const tch = await getOverviewTeaching(tx, session.ctx, q);
      const par = await getOverviewParents(tx, session.ctx, q);
      return [tch, par] as const;
    }),
    loadOwnerAlertPanel(session, params.branchId),
  ]);
  // The picker and the comparison follow the branches this user may read finance figures for.
  const pickable = allBranches.filter((b) => financeAllowed.has(b.id));
  const covered = pickable.filter((b) => branchIds.includes(b.id));
  const overview = buildTeachingOverview({ month: params.month, currentMonth, months: overviewMonths(params.month), branches: covered.map((b) => ({ id: b.id, name: b.name })), teaching, parents });
  const tm = await getTranslations("ownerOverview.teaching");
  const r = await getTranslations("reportDashboard");

  return (
    <div className={PAGE}>
      <DashboardHeader title={t("title")} subtitle={tm("subtitle")} testId="teaching-header" />
      <OverviewTabs session={session} current="teaching" query={overviewQuery({ branchId: params.branchId, month: params.month === currentMonth ? null : params.month })} />
      <FilterBar
        action={TEACHING_PAGE}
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
        applyLabel={r("apply")}
        testId="teaching-filters"
      />
      {pickable.length === 1 ? (
        <p className="text-sm text-muted-foreground" data-testid="teaching-scope">
          {tm("scope", { branch: pickable[0].name })}
        </p>
      ) : null}
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="teaching-branch-problem">
          {tm("filters.branchProblem")}
        </p>
      ) : null}
      {alerts && <OwnerAlertPanel items={alerts.items} settings={alerts.settings} />}
      <TeachingView overview={overview} view={{ branchId: params.branchId, month: params.month }} />
    </div>
  );
}
