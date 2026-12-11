import { DownloadIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar } from "@/components/charts/filter-bar";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { financeQuery, monthOf, parseFinanceParams, reportMonths } from "@/features/finance-reports/params";
import { financeBranchIds, getEarnedOutstandingReport } from "@/features/finance-reports/service";
import { overdueQuery } from "@/features/follow-ups/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { EarnedReportBody } from "./earned-report-body";
import { EarnedOutstandingTable } from "./earned-outstanding-table";

// Reports > Finance > Earned and outstanding (issue #168): earned, received-not-earned and
// outstanding tuition at a month end per branch and course (#124), and overdue tuition by age with
// a link to the overdue list for each bucket (#118), with an Excel export. Office staff screen,
// desktop-first, an analytics dashboard since #386 (tiles with change and sparkline, six-month trend, overdue by age, courses and
// branches ranked, the table folded away), cards below lg. Owner, branch managers and accountants of their
// branches; sales, HR and teachers see a refusal (403, audited) before anything is looked up.
// Filters live in the URL (a plain GET form, so it works before JavaScript loads).
export default function EarnedOutstandingPage({ searchParams }: PageProps<"/staff/reports/earned-outstanding">) {
  return (
    <Suspense fallback={<Loading />}>
      <EarnedOutstandingContent searchParams={searchParams} />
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

async function EarnedOutstandingContent({ searchParams }: Pick<PageProps<"/staff/reports/earned-outstanding">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("earnedOutstanding");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  // The month list depends on today in the center's time zone, so the zone is read first.
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseFinanceParams(raw, currentMonth);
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
  const [allBranches, report] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getEarnedOutstandingReport(tx, session.ctx, { branchIds, month: params.month })),
  ]);
  const branches = allBranches.filter((b) => financeAllowed.has(b.id));
  // The branch picker and branch column follow the branches this user may read finance reports
  // for, not every branch they hold (a role with finance at one branch sees neither).
  const showBranch = financeAllowed.size > 1;
  const exportHref = `/api/reports/earned-outstanding/export${financeQuery({ branchId: params.branchId, month: params.month })}`;
  const monthLabel = (m: string) => t("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const today = formatDate(todayIn(zone));
  const tableOpen = (Array.isArray(raw.table) ? raw.table[0] : raw.table) === "1";

  const months = reportMonths(currentMonth).map((m) => ({ value: m, label: monthLabel(m) }));
  const r = await getTranslations("reportDashboard");

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardHeader title={t("title")} subtitle={t("subtitle")} asOf={t("asOf", { date: formatDate(report.monthEnd) })} testId="earned-header" />
      <FilterBar
        action="/staff/reports/earned-outstanding"
        label={r("filterLabel")}
        testId="earned-filters"
        month={{ label: t("filters.month"), name: "month", value: params.month, options: months }}
        branch={showBranch ? { label: t("filters.branch"), allLabel: t("filters.branchAny"), value: params.branchId, options: branches } : undefined}
        applyLabel={r("apply")}
        actions={
          <Button asChild variant="outline">
            <a href={exportHref} data-testid="earned-export">
              <DownloadIcon aria-hidden />
              {t("exportButton")}
            </a>
          </Button>
        }
      />
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="earned-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}

      <EarnedReportBody
        report={report}
        view={{ branchId: params.branchId, month: params.month, currentMonth }}
        currentMonth={currentMonth}
        today={today}
        showBranch={showBranch}
        tableOpen={tableOpen}
        tables={<EarnedOutstandingTable rows={report.rows} total={report.total} showBranch={showBranch} />}
        overdueHref={`/staff/tuition/overdue${overdueQuery({ branchId: params.branchId })}`}
      />
    </div>
  );
}
