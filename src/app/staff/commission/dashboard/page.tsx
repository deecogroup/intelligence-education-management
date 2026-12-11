import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { monthOfDate } from "@/features/commission/form";
import { parseDashboardParams, pickerMonths } from "@/features/sales-dashboard/params";
import { parseTrendHidden } from "@/features/sales-dashboard/series";
import { getSalesDashboard } from "@/features/sales-dashboard/service";
import type { TrendView } from "@/features/sales-dashboard/trend";
import { getSalesTrend } from "@/features/sales-dashboard/trend-service";
import { canSetTargets } from "@/features/sales-targets/access";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { BranchCompare } from "./charts";
import { DashboardFilters } from "./dashboard-filters";
import { ManagerBranch } from "./manager-view";
import { SalesBranch } from "./sales-view";
import { BranchTable, Folded } from "./tables";

// Sales dashboard (issue #164, slice D). Sales: "Tổng quan bán hàng của tôi", their own target vs actual,
// pipeline, conversion and rank, phone first, with no other person's amounts. Owner, branch managers
// and accountants: the same per salesperson and for the branch (desktop first). HR and teachers, a
// branch that is not the user's and a salesperson asking for someone else get the refusal page (403,
// audited) before anything is looked up. Filters live in the URL: `month`, `branch`, `salesUserId`
// (managers only).
export default function SalesDashboardPage({ searchParams }: PageProps<"/staff/commission/dashboard">) {
  return (
    <Suspense>
      <SalesDashboardContent searchParams={searchParams} />
    </Suspense>
  );
}

async function SalesDashboardContent({ searchParams }: Pick<PageProps<"/staff/commission/dashboard">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("salesDashboard");
  const isSales = session.role === "sales";
  const params = parseDashboardParams(await searchParams);
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{isSales ? t("titleMine") : t("title")}</h1>;
  // A salesperson's figures are filtered by owner: say whose, so asking for another is refused as "own".
  const subjectUserId = params.salesUserId ?? (isSales ? session.userId : undefined);
  if (!(await checkPageAccess(session, "read", "sales_dashboard", params.branchId, { subjectUserId }))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOfDate(todayIn(zone));
  const input = {
    month: params.month,
    branchId: params.branchId ?? undefined,
    salesUserId: params.salesUserId ?? undefined,
  };
  // The trend is one read for the whole range of six months (never one per month), as the same user.
  const [branches, result, trendResult] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getSalesDashboard({ tx }, session.ctx, input)),
    withTenant(session.ctx, (tx) => getSalesTrend({ tx }, session.ctx, input)),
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
        month: params.month,
        branchId: params.branchId ?? undefined,
      }),
    );
    if (!again.ok) throw new Error(`sales dashboard failed: ${again.error.code}`);
    data = again.data;
  }
  const focusId = salesProblem ? null : params.salesUserId;
  // Setting targets is for managers only (sales never see the link), so no lookups for sales.
  const canTarget = isSales
    ? new Map<string, boolean>()
    : await withTenant(session.ctx, async (tx) => {
        const flags = await Promise.all(data.branches.map(async (b) => [b.branchId, await canSetTargets(tx, session.ctx, b.branchId)] as const));
        return new Map(flags);
      });
  const months = pickerMonths(currentMonth, data.month);
  const people = isSales
    ? null
    : [...new Map(data.branches.flatMap((b) => b.people.map((p) => [p.salesUserId, { id: p.salesUserId, name: p.salesName }] as const))).values()].sort((a, b) => a.name.localeCompare(b.name, "vi"));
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
  const showBranchName = data.branches.length > 1;
  const view: TrendView = {
    month: data.month,
    currentMonth,
    branchId: isSales ? null : params.branchId,
    salesUserId: isSales ? null : focusId,
    hide: parseTrendHidden((await searchParams).hide),
  };
  // The branch comparison: owner, accountant and branch manager with more than one branch in view; never for sales
  // (they have no branch totals) and not for one person.
  const compare =
    !isSales && !focusId && data.branches.length > 1
      ? data.branches.flatMap((b) =>
          b.total
            ? [
                {
                  id: b.branchId,
                  name: b.branchName,
                  revenueVnd: b.total.revenueVnd,
                  revenueTargetVnd: b.total.revenueTargetVnd,
                },
              ]
            : [],
        )
      : [];
  // A focused person: only the branches where they have figures (others would show their whole team).
  const shown = focusId ? data.branches.filter((b) => b.people.some((p) => p.salesUserId === focusId)) : data.branches;

  return (
    <div className={isSales ? "mx-auto flex w-full max-w-3xl flex-col gap-5" : "mx-auto flex w-full max-w-7xl flex-col gap-6"} data-testid="sales-dashboard">
      {heading}
      <p className="text-sm text-muted-foreground">{isSales ? t("introMine") : t("intro")}</p>
      <DashboardFilters month={data.month} months={months} branchId={isSales ? null : params.branchId} branches={isSales ? [] : branches} salesUserId={focusId} people={people} hide={view.hide} />
      {problems}
      {pending}
      {data.branches.length === 0 ? (
        <EmptyState title={isSales ? t("empty.mineTitle") : t("empty.title")} description={isSales ? t("empty.mineDescription") : t("empty.description")} />
      ) : isSales ? (
        data.branches.map((b) => <SalesBranch key={b.branchId} branch={b} showBranchName={showBranchName} counts={data.enrolmentCounts} canSetTargets={false} trend={trend} view={view} />)
      ) : (
        <>
          {compare.length > 1 ? (
            <>
              <BranchCompare branches={compare} view={view} />
              <Folded id="sd-data-branches" testId="sd-data-branches">
                <BranchTable branches={compare} />
              </Folded>
            </>
          ) : null}
          {shown.map((b) => (
            <ManagerBranch
              key={b.branchId}
              branch={b}
              month={data.month}
              branchFilter={params.branchId}
              focusId={focusId}
              counts={data.enrolmentCounts}
              showBranchName={showBranchName}
              canSetTargets={canTarget.get(b.branchId) ?? false}
              trend={trend}
              view={view}
            />
          ))}
        </>
      )}
    </div>
  );
}
