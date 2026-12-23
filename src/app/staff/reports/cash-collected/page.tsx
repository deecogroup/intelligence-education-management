import { DownloadIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant, withTenantSnapshot } from "@/db";
import { cashQuery, parseCashParams } from "@/features/finance-reports/cash-params";
import { previousMonthRange } from "@/features/finance-reports/pay-commission-chart";
import { getCashReport, getCashTotals } from "@/features/finance-reports/cash-service";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { CashCharts } from "./cash-charts";
import { CashDetails, CashTables } from "./cash-tables";

// Reports > Finance > Cash collected, refunds, transfers and pauses (issue #167): per month and
// branch (and combined) the cash collected by method, refunds, the money carried by transfers
// (not cash) and the pauses, with the lists behind them and an Excel export. Office staff screen,
// chart-first since #322 (figure cards, monthly chart, method split, branch comparison, tables folded). Owner, branch managers and accountants of their
// branches; sales, HR and teachers see a refusal (403, audited) before anything is looked up.
// Filters live in the URL (a plain GET form, so it works before JavaScript loads).
export default function CashCollectedPage({ searchParams }: PageProps<"/staff/reports/cash-collected">) {
  return (
    <Suspense fallback={<Loading />}>
      <CashCollectedContent searchParams={searchParams} />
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

async function CashCollectedContent({ searchParams }: Pick<PageProps<"/staff/reports/cash-collected">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("cashReport");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseCashParams(raw, currentMonth);
  // Before any lookup: sales, HR and teachers, and a branch named in the URL that is not the
  // user's, are refused and audited (issue #6, AC7).
  if (!(await checkPageAccess(session, "read", "finance_reports", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
  const financeAllowed = new Set(allowedBranchIdsFor(session, "read", "finance_reports"));
  // The previous period of the same length feeds the change on the figure cards: the same service, as
  // the same user, aggregates only (getCashTotals), so the cards never show more than the table.
  const prevRange = previousMonthRange(params.from, params.to);
  const [allBranches, [report, previous]] = await Promise.all([
    listAllowedBranches(session),
    // One REPEATABLE READ snapshot: the report, its course breakdown and the previous period agree even if
    // a payment is recorded meanwhile (#594). Sequential: statements share one connection.
    withTenantSnapshot(session.ctx, async (tx) => {
      const current = await getCashReport(tx, session.ctx, { branchIds, from: params.from, to: params.to });
      const before = await getCashTotals(tx, session.ctx, { branchIds, ...prevRange });
      return [current, before] as const;
    }),
  ]);
  const branches = allBranches.filter((b) => financeAllowed.has(b.id));
  // The branch picker and branch column follow the branches this user may read finance reports
  // for, not every branch they hold (a role with finance at one branch sees neither).
  const showBranch = financeAllowed.size > 1;
  const exportHref = `/api/reports/cash-collected/export${cashQuery({ branchId: params.branchId, from: params.from, to: params.to })}`;
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const r = await getTranslations("reportDashboard");
  // Presets drop from/to and keep the branch; the branch form keeps the resolved range (months= for a preset, from/to for a custom one).
  const path = "/staff/reports/cash-collected";
  const presets = periodPresets(path, { branch: params.branchId }, params.months, {
    1: r("presets.1"),
    3: r("presets.3"),
    6: r("presets.6"),
    12: r("presets.12"),
  });
  const hasData = report.total.paymentCount + report.total.refundCount + report.total.transferOutCount + report.total.transferInCount + report.total.pausesStarted + report.total.pausesEnded > 0 || report.details.pauses.length > 0;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardHeader
        title={t("title")}
        subtitle={t("subtitle")}
        asOf={t("period", {
          from: shortMonth(report.from),
          to: shortMonth(report.to),
        })}
        testId="cash-header"
      />
      <FilterBar
        action={path}
        label={r("filterLabel")}
        testId="cash-filters"
        presets={presets}
        presetsLabel={r("presetsLabel")}
        hidden={params.months ? { months: params.months } : { from: params.from, to: params.to }}
        branch={
          showBranch
            ? {
                label: t("filters.branch"),
                allLabel: t("filters.branchAny"),
                value: params.branchId,
                options: branches,
              }
            : undefined
        }
        applyLabel={r("apply")}
        actions={
          <Button asChild variant="outline">
            <a href={exportHref} data-testid="cash-export">
              <DownloadIcon aria-hidden />
              {t("exportButton")}
            </a>
          </Button>
        }
      />
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="cash-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      {hasData ? null : <EmptyState title={t("empty.title")} description={t("empty.description")} />}
      {hasData ? <CashCharts report={report} previous={previous} showBranch={showBranch} view={{ branchId: params.branchId, from: params.from, to: params.to }} currentMonth={currentMonth} tables={<CashTables rows={report.rows} total={report.total} currentMonth={currentMonth} />} /> : null}
      {hasData ? <CashDetails refunds={report.details.refunds} transfers={report.details.transfers} pauses={report.details.pauses} truncated={report.details.truncated} showBranch={showBranch} /> : null}
    </div>
  );
}
