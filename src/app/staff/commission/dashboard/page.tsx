import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { monthOfDate } from "@/features/commission/form";
import { dashboardPeriod, dashboardQuery, parseDashboardParams } from "@/features/sales-dashboard/params";
import { getSalesDashboard } from "@/features/sales-dashboard/service";
import { chartMonthCount, type TrendView } from "@/features/sales-dashboard/trend";
import { getSalesTrend } from "@/features/sales-dashboard/trend-service";
import { canSetTargets } from "@/features/sales-targets/access";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { SalesDashboardBody } from "./dashboard-body";

// Sales dashboard (issues #164, #388, slice D), an analytics dashboard (docs/design/report-dashboards.md). Sales: "Tổng quan
// bán hàng của tôi", their own target vs actual, pipeline, conversion and rank, phone first, with no other person's amounts.
// Owner, branch managers and accountants: the same per salesperson and for the branch (desktop first). HR and teachers, a
// branch that is not the user's and a salesperson asking for someone else get the refusal page (403, audited) before
// anything is looked up. Filters live in the URL: `months` (1, 3, 6 or 12; default 6, resolved into the period before
// anything is read), `month` (last month of the period, an old link; default the current month), `branch`, `salesUserId`
// (managers only).
export default function SalesDashboardPage({ searchParams }: PageProps<"/staff/commission/dashboard">) {
  return (
    <Suspense fallback={<Loading />}>
      <SalesDashboardContent searchParams={searchParams} />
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

async function SalesDashboardContent({ searchParams }: Pick<PageProps<"/staff/commission/dashboard">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("salesDashboard");
  const r = await getTranslations("reportDashboard");
  const isSales = session.role === "sales";
  const params = parseDashboardParams(await searchParams);
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{isSales ? t("titleMine") : t("title")}</h1>;
  // A salesperson's figures are filtered by owner: say whose, so asking for another is refused as "own".
  const subjectUserId = params.salesUserId ?? (isSales ? session.userId : undefined);
  if (!(await checkPageAccess(session, "read", "sales_dashboard", params.branchId, { subjectUserId }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOfDate(todayIn(zone));
  const period = dashboardPeriod(params, currentMonth);
  const input = {
    month: period.to,
    branchId: params.branchId ?? undefined,
    salesUserId: params.salesUserId ?? undefined,
  };
  // One trend read covers the period and the one before it (the change chips), at least six months for the chart: never one
  // read per month, always as the same user.
  const span = Math.max(2 * period.count, chartMonthCount(period.count));
  const [branches, result, trendResult] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getSalesDashboard({ tx }, session.ctx, input)),
    withTenant(session.ctx, (tx) => getSalesTrend({ tx }, session.ctx, { ...input, span })),
  ]);
  if (!trendResult.ok) throw new Error(`sales trend failed: ${trendResult.error.code}`);
  const trend = trendResult.data;
  const salesProblem = !result.ok && result.error.code === "sales_dashboard.sales_user_invalid";
  let data = result.ok ? result.data : null;
  if (!result.ok && !salesProblem) throw new Error(`sales dashboard failed: ${result.error.code}`);
  if (!data) {
    // An unknown person: show the branch view and say so.
    const again = await withTenant(session.ctx, (tx) =>
      getSalesDashboard({ tx }, session.ctx, {
        month: period.to,
        branchId: params.branchId ?? undefined,
      }),
    );
    if (!again.ok) throw new Error(`sales dashboard failed: ${again.error.code}`);
    data = again.data;
  }
  const focusId = salesProblem ? null : params.salesUserId;
  const focusPerson = focusId ? data.branches.flatMap((b) => b.people).find((p) => p.salesUserId === focusId) : undefined;
  const focus = focusId && focusPerson ? { id: focusId, name: focusPerson.salesName } : null;
  // Setting targets is for managers only (sales never see the link), so no lookups for sales.
  const canTarget = isSales
    ? new Map<string, boolean>()
    : await withTenant(session.ctx, async (tx) => {
        const flags = await Promise.all(data.branches.map(async (b) => [b.branchId, await canSetTargets(tx, session.ctx, b.branchId)] as const));
        return new Map(flags);
      });
  const monthShort = (m: string) => `${m.slice(5)}/${m.slice(0, 4)}`;
  const problems = (
    <>
      {params.monthProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="sd-month-problem">
          {t("monthProblem")}
        </p>
      ) : null}
      {salesProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="sd-sales-problem">
          {t("salesProblem")}
        </p>
      ) : null}
    </>
  );
  const pending =
    data.pendingCount > 0 ? (
      <p role="status" className="rounded-md border border-dashed p-3 text-sm text-muted-foreground" data-testid="sd-pending">
        {t("pending")}
      </p>
    ) : null;
  const view: TrendView = {
    month: period.to,
    count: period.count,
    currentMonth,
    branchId: isSales ? null : params.branchId,
    salesUserId: isSales ? null : focusId,
  };
  const filterBranch = isSales ? [] : branches;
  // The presets keep the branch and the person but drop `month`, so a bookmark keeps moving (reports.md section 1a).
  const presetParams = { branch: isSales ? null : params.branchId, salesUserId: isSales ? null : focusId };
  const labels = { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") } as const;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4" data-testid="sales-dashboard">
      <DashboardHeader
        title={isSales ? t("titleMine") : t("title")}
        subtitle={isSales ? t("subtitleMine") : t("subtitle")}
        asOf={t("trend.range", { from: monthShort(period.from), to: monthShort(period.to) })}
        testId="sd-header"
      />
      <FilterBar
        action="/staff/commission/dashboard"
        label={t("filters.label")}
        testId="sd-filters"
        presets={periodPresets("/staff/commission/dashboard", presetParams, period.active, labels)}
        presetsLabel={r("presetsLabel")}
        branch={filterBranch.length > 1 ? { label: t("filters.branch"), allLabel: t("filters.branchAny"), value: params.branchId, options: filterBranch } : undefined}
        hidden={{ months: params.months, month: params.month }}
        applyLabel={r("apply")}
      />
      {problems}
      {pending}
      {focus ? (
        <p className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="sd-focus">
          <span className="font-medium">{t("team.focusTitle", { name: focus.name })}</span>
          <Link
            href={`/staff/commission/dashboard${dashboardQuery({ month: params.month, months: params.months, branchId: params.branchId })}`}
            className="inline-flex min-h-touch items-center text-primary-text underline-offset-4 hover:underline lg:min-h-8"
            data-testid="sd-focus-back"
          >
            {t("team.back")}
          </Link>
        </p>
      ) : null}
      {data.branches.length === 0 ? (
        <EmptyState title={isSales ? t("empty.mineTitle") : t("empty.title")} description={isSales ? t("empty.mineDescription") : t("empty.description")} />
      ) : (
        <SalesDashboardBody isSales={isSales} data={data} trend={trend} view={view} focus={focus} canSetTargets={canTarget} />
      )}
    </div>
  );
}
