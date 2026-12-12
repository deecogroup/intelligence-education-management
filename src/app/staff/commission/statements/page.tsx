import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { parseStatementParams } from "@/features/commission-statements/form";
import { chartMonthCount, commissionPeriod, parsePresetMonths } from "@/features/commission/period";
import type { TrendView } from "@/features/commission/trend";
import { listCommissionStatements } from "@/features/commission-statements/service";
import { getCommissionTrend } from "@/features/commission/trend-service";
import { pickerMonths } from "@/features/commission/params";
import { monthOfDate } from "@/features/commission/form";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { can, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { BuildStatements } from "./build-statements";
import { StatementsHeader } from "./statements-header";
import { StatementTable } from "./statement-table";

// Commission statements (issue #153, slice D). Owner, branch managers and accountants: the month's
// statements per salesperson and branch (desktop first), drafts included; the owner and accountants build
// them and export the month. Sales: their own approved statements (phone first), nothing else. HR and
// teachers get the refusal page (403, audited) before anything is looked up. Filters live in the URL.
export default function StatementsPage({ searchParams }: PageProps<"/staff/commission/statements">) {
  return (
    <Suspense fallback={<Loading />}>
      <StatementsContent searchParams={searchParams} />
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

async function StatementsContent({ searchParams }: Pick<PageProps<"/staff/commission/statements">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("commissionStatements");
  const tc = await getTranslations("commission");
  const isSales = session.role === "sales";
  const raw = await searchParams;
  const params = parseStatementParams(raw);
  const months = parsePresetMonths(raw.months);
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{isSales ? t("titleMine") : t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "commission_statements", params.branchId, { subjectUserId: isSales ? session.userId : undefined }))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOfDate(todayIn(zone));
  const [branches, result] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => listCommissionStatements({ tx }, session, { month: params.month, branchId: params.branchId ?? undefined })),
  ]);
  if (!result.ok) throw new Error(`commission statements failed: ${result.error.code}`);
  const { month, statements, buildableBranchIds } = result.data;
  // The header covers the period of `months` ending with the listed month and the one before it (the change chips), at
  // least six months for the chart: one read (never one per month), as the same user.
  const period = commissionPeriod({ months, month }, month);
  const trendSpan = Math.max(2 * period.count, chartMonthCount(period.count));
  const trendResult = await withTenant(session.ctx, (tx) => getCommissionTrend({ tx }, session.ctx, { month, branchId: params.branchId ?? undefined, span: trendSpan }));
  if (!trendResult.ok) throw new Error(`commission trend failed: ${trendResult.error.code}`);
  const view: TrendView = { month, count: period.count, currentMonth, branchId: isSales ? null : params.branchId };
  const header = <StatementsHeader trend={trendResult.data} view={view} showDraft={!isSales} listHref="#statement-list" />;
  const r = await getTranslations("reportDashboard");
  const canApproveLink = can(session, "read", "commission_statement_approval");
  const filterBar = (
    <FilterBar
      action="/staff/commission/statements"
      label={t("list.filtersLabel")}
      testId="statement-filters"
      presets={periodPresets("/staff/commission/statements", { month: params.month, branch: isSales ? null : params.branchId }, period.active, { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") })}
      presetsLabel={r("presetsLabel")}
      period={{ label: t("list.month"), name: "month", value: month, options: pickerMonths(currentMonth, month).map((m) => ({ value: m, label: t("monthOption", { month: m.slice(5), year: m.slice(0, 4) }) })) }}
      branch={!isSales && branches.length > 1 ? { label: t("list.branch"), allLabel: t("list.branchAny"), value: params.branchId, options: branches } : undefined}
      hidden={{ months }}
      applyLabel={r("apply")}
      actions={
        !isSales && canApproveLink ? (
          <Button asChild variant="outline">
            <Link href="/staff/commission/approvals" data-testid="statement-approvals-link">
              {t("list.approvalsLink")}
            </Link>
          </Button>
        ) : undefined
      }
    />
  );
  const asOf = tc("trend.range", { from: `${period.from.slice(5)}/${period.from.slice(0, 4)}`, to: `${month.slice(5)}/${month.slice(0, 4)}` });
  const monthText = t("monthLabel", { month: month.slice(5), year: month.slice(0, 4) });
  const buildable = branches.filter((b) => buildableBranchIds.includes(b.id) && (!params.branchId || b.id === params.branchId));
  const canExportMonth = !isSales && can(session, "read", "commission_statements");
  const exportBranchId = params.branchId ?? (branches.length === 1 ? branches[0].id : null);
  const problem = params.monthProblem ? (
    <p role="alert" className="text-sm text-destructive" data-testid="statement-month-problem">
      {t("monthProblem")}
    </p>
  ) : null;

  const top = (
    <>
      <DashboardHeader title={isSales ? t("titleMine") : t("title")} subtitle={isSales ? t("subtitleMine") : t("subtitle")} asOf={asOf} testId="statements-header" />
      {filterBar}
      {problem}
      {header}
    </>
  );
  const listTitle = (
    <h2 id="statement-list" className="scroll-mt-4 text-base font-semibold">
      {t("list.title", { month: monthText })}
    </h2>
  );

  if (isSales) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
        {top}
        {listTitle}
        {statements.length === 0 ? (
          <EmptyState title={t("list.empty.mineTitle")} description={t("list.empty.mineDescription")} />
        ) : (
          <StatementTable statements={statements} showSales={false} showBranch={branches.length > 1} showTotals={false} />
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      {top}
      {listTitle}
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm font-medium" data-testid="statement-count">
          {t("list.count", { count: statements.length })}
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canExportMonth && exportBranchId ? (
            <Button asChild variant="outline">
              <a href={`/api/commission/statements/export?month=${month}&branchId=${exportBranchId}`} data-testid="statement-export-month">
                {t("list.exportMonth")}
              </a>
            </Button>
          ) : null}
          {buildable.length > 0 ? <BuildStatements month={month} monthText={monthText} branches={buildable} defaultBranchId={params.branchId} /> : null}
        </div>
      </div>
      {statements.length === 0 ? (
        <EmptyState title={t("list.empty.title")} description={buildable.length > 0 ? t("list.empty.descriptionBuild") : t("list.empty.description")} />
      ) : (
        <StatementTable statements={statements} showSales showBranch={branches.length > 1} showTotals />
      )}
    </div>
  );
}
