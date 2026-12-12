import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { getCommissionSummary, listCommissionLines } from "@/features/commission/service";
import { chartMonthCount, commissionPeriod, parsePresetMonths } from "@/features/commission/period";
import { branchFigures, hasFigures, monthlyFigures, ownMonthlyFigures, type TrendView } from "@/features/commission/trend";
import { getCommissionTrend } from "@/features/commission/trend-service";
import { commissionQuery, parseCommissionParams } from "@/features/commission/params";
import { monthOfDate } from "@/features/commission/form";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { can, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { CommissionLines } from "./commission-lines";
import { CommissionTeam } from "./commission-team";
import { OwnBody } from "./overview-own";
import { BranchTable, MonthlyTable, OwnMonthlyTable, PersonTable } from "./overview-tables";
import { TeamBody } from "./overview-team";

// Commission (issues #152, #389, slice D), an analytics dashboard (docs/design/report-dashboards.md). Sales: "My
// commission", their approved statements and running total (phone first) and their own lines. Owner, branch managers and
// accountants: commission per salesperson and branch (desktop first), a branch filter, a drill-down to one salesperson's
// lines (?salesUserId=) and a link to the unassigned payments. HR and teachers, a salesperson asking for someone else's
// lines and a branch that is not the user's get the refusal page (403, audited) before anything is looked up. Filters
// live in the URL: `months` (1, 3, 6 or 12; default 6, resolved into the period before anything is read), `month` (last
// month of the period; default the current one), `branch`, `salesUserId` (managers only).
export default function CommissionPage({ searchParams }: PageProps<"/staff/commission">) {
  return (
    <Suspense fallback={<Loading />}>
      <CommissionContent searchParams={searchParams} />
    </Suspense>
  );
}

async function Loading() {
  const r = await getTranslations("reportDashboard");
  return (
    <div className="mx-auto w-full max-w-6xl">
      <DashboardSkeleton label={r("loading")} />
    </div>
  );
}

async function CommissionContent({ searchParams }: Pick<PageProps<"/staff/commission">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("commission");
  const r = await getTranslations("reportDashboard");
  const isSales = session.role === "sales";
  const raw = await searchParams;
  const params = { ...parseCommissionParams(raw), months: parsePresetMonths(raw.months) };
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{isSales ? t("titleMine") : t("title")}</h1>;
  // A salesperson's own rows are filtered by owner: say whose, so asking for another is refused as "own".
  const subjectUserId = params.salesUserId ?? (isSales ? session.userId : undefined);
  if (!(await checkPageAccess(session, "read", "commission", params.branchId, { subjectUserId }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOfDate(todayIn(zone));
  const period = commissionPeriod(params, currentMonth);
  const input = { month: period.to, branchId: params.branchId ?? undefined, span: period.count };
  // One trend read covers the period and the one before it (the change chips), at least six months for the chart: never one
  // read per month, always as the same user.
  const trendSpan = Math.max(2 * period.count, chartMonthCount(period.count));
  const [branches, summaryResult, trendResult, linesResult] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getCommissionSummary({ tx }, session.ctx, input)),
    withTenant(session.ctx, (tx) => getCommissionTrend({ tx }, session.ctx, { month: period.to, branchId: input.branchId, span: trendSpan })),
    // Sales always see their lines; the others only for a drilled-down salesperson.
    isSales || params.salesUserId
      ? withTenant(session.ctx, (tx) => listCommissionLines({ tx }, session.ctx, { ...input, salesUserId: params.salesUserId ?? undefined }))
      : Promise.resolve(null),
  ]);
  if (!summaryResult.ok) throw new Error(`commission summary failed: ${summaryResult.error.code}`);
  if (!trendResult.ok) throw new Error(`commission trend failed: ${trendResult.error.code}`);
  const summary = summaryResult.data;
  const trend = trendResult.data;
  const view: TrendView = { month: period.to, count: period.count, currentMonth, branchId: isSales ? null : params.branchId };
  const salesProblem = linesResult !== null && !linesResult.ok && linesResult.error.code === "commission.sales_user_invalid";
  if (linesResult && !linesResult.ok && !salesProblem) throw new Error(`commission lines failed: ${linesResult.error.code}`);
  const lines = linesResult?.ok ? linesResult.data.lines : [];
  const monthShort = (m: string) => `${m.slice(5)}/${m.slice(0, 4)}`;
  const pending = summary.pendingCount > 0 ? (
    <p role="status" className="rounded-md border border-dashed p-3 text-sm text-muted-foreground" data-testid="commission-pending">
      {t("pending", { count: summary.pendingCount })}
    </p>
  ) : null;
  const problems = (
    <>
      {params.monthProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="commission-month-problem">
          {t("monthProblem")}
        </p>
      ) : null}
      {salesProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="commission-sales-problem">
          {t("salesProblem")}
        </p>
      ) : null}
    </>
  );
  const presetLabels = { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") } as const;
  // The presets keep the branch and the person but drop `month`, so a bookmark keeps moving (reports.md section 1a).
  const presetParams = { branch: isSales ? null : params.branchId, salesUserId: isSales ? null : params.salesUserId };
  const asOf = t("trend.range", { from: monthShort(period.from), to: monthShort(period.to) });
  const filterBar = (actions?: React.ReactNode) => (
    <FilterBar
      action="/staff/commission"
      label={t("filters.label")}
      testId="commission-filters"
      presets={periodPresets("/staff/commission", presetParams, period.active, presetLabels)}
      presetsLabel={r("presetsLabel")}
      branch={!isSales && branches.length > 1 ? { label: t("filters.branch"), allLabel: t("filters.branchAny"), value: params.branchId, options: branches } : undefined}
      hidden={{ months: params.months, month: params.month, salesUserId: isSales ? null : params.salesUserId }}
      applyLabel={r("apply")}
      actions={actions}
    />
  );

  if (isSales) {
    const own = ownMonthlyFigures(trend);
    const ownChart = own.slice(own.length - chartMonthCount(period.count));
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
        <DashboardHeader title={t("titleMine")} subtitle={t("subtitleMine")} asOf={asOf} testId="commission-header" />
        {filterBar()}
        {problems}
        {pending}
        <OwnBody trend={trend} view={view} tables={<OwnMonthlyTable figures={ownChart} currentMonth={currentMonth} />} />
        <section aria-labelledby="commission-lines-title" className="flex flex-col gap-3">
          <h2 id="commission-lines-title" className="text-lg font-semibold">
            {t("lines.title")}
          </h2>
          {lines.length === 0 ? <EmptyState title={t("lines.empty.title")} description={t("lines.empty.description")} /> : <CommissionLines lines={lines} />}
        </section>
      </div>
    );
  }

  const drilledName = params.salesUserId ? summary.rows.find((r) => r.salesUserId === params.salesUserId)?.salesName : undefined;
  const canSeeUnassigned = can(session, "read", "commission_unassigned");
  const figures = monthlyFigures(trend);
  const chartFigures = figures.slice(figures.length - chartMonthCount(period.count));
  const periodMonths = figures.slice(figures.length - period.count).map((f) => f.month);
  const empty = summary.rows.length === 0 && !hasFigures(figures, ["approved", "draft", "unfiled"]);
  // The branch comparison: more than one branch in view (the user holds several and none is picked), never for one.
  const showBranchCompare = !params.branchId && branches.length > 1;
  const compare = showBranchCompare ? branches.map((b) => ({ id: b.id, name: b.name })) : [];
  const compareTable = showBranchCompare ? branchFigures(trend, periodMonths, branches.map((b) => b.id)).map((f, i) => ({ ...f, name: branches[i].name })) : [];
  const unassigned = canSeeUnassigned ? (
    <Button asChild variant="outline">
      <Link href={`/staff/commission/unassigned${commissionQuery({ month: period.to, branchId: params.branchId })}`} data-testid="commission-unassigned-link">
        {t("unassignedLink")}
      </Link>
    </Button>
  ) : undefined;
  const tables = (
    <>
      {empty ? null : <MonthlyTable figures={chartFigures} currentMonth={currentMonth} />}
      {summary.rows.length > 0 ? <PersonTable rows={summary.rows} trend={trend} months={periodMonths} /> : null}
      {compareTable.length > 1 ? <BranchTable branches={compareTable} /> : null}
      <section aria-labelledby="commission-team-title" className="flex flex-col gap-3">
        <h3 id="commission-team-title" className="text-base font-semibold">
          {t("team.title")}
        </h3>
        {summary.rows.length === 0 ? (
          <EmptyState title={t("team.empty.title")} description={t("team.empty.description")} />
        ) : (
          <CommissionTeam summary={summary} linesHref={(row) => `/staff/commission${commissionQuery({ month: period.to, months: params.months, branchId: params.branchId, salesUserId: row.salesUserId })}`} />
        )}
      </section>
    </>
  );
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardHeader title={t("title")} subtitle={t("subtitleTeam")} asOf={asOf} testId="commission-header" />
      {filterBar(unassigned)}
      {problems}
      {pending}
      {empty ? (
        <EmptyState title={t("team.empty.title")} description={t("team.empty.description")} />
      ) : (
        <TeamBody rows={summary.rows} trend={trend} view={view} compare={compare} showBranchOnRank={showBranchCompare} tables={tables} />
      )}
      {params.salesUserId && !salesProblem ? (
        <section id="commission-lines" aria-labelledby="commission-lines-title" className="flex scroll-mt-4 flex-col gap-3" data-testid="commission-drilldown">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="commission-lines-title" className="text-lg font-semibold">
              {drilledName ? t("lines.titleFor", { name: drilledName }) : t("lines.title")}
            </h2>
            <Link href={`/staff/commission${commissionQuery({ month: params.month, months: params.months, branchId: params.branchId })}`} className="inline-flex min-h-touch items-center text-sm text-primary-text underline-offset-4 hover:underline lg:min-h-8">
              {t("team.back")}
            </Link>
          </div>
          {lines.length === 0 ? <EmptyState title={t("lines.empty.title")} /> : <CommissionLines lines={lines} />}
        </section>
      ) : null}
    </div>
  );
}
