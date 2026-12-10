import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { parseStatementParams } from "@/features/commission-statements/form";
import { listCommissionStatements } from "@/features/commission-statements/service";
import { getCommissionTrend } from "@/features/commission/trend-service";
import { pickerMonths } from "@/features/commission/params";
import { monthOfDate } from "@/features/commission/form";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { can, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { BuildStatements } from "./build-statements";
import { StatementFilters } from "./statement-filters";
import { StatementsHeader } from "./statements-header";
import { StatementTable } from "./statement-table";

// Commission statements (issue #153, slice D). Owner, branch managers and accountants: the month's
// statements per salesperson and branch (desktop first), drafts included; the owner and accountants build
// them and export the month. Sales: their own approved statements (phone first), nothing else. HR and
// teachers get the refusal page (403, audited) before anything is looked up. Filters live in the URL.
export default function StatementsPage({ searchParams }: PageProps<"/staff/commission/statements">) {
  return (
    <Suspense>
      <StatementsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function StatementsContent({ searchParams }: Pick<PageProps<"/staff/commission/statements">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("commissionStatements");
  const isSales = session.role === "sales";
  const params = parseStatementParams(await searchParams);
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
  // The header's trend is one read for the six months ending at the listed month (never one per month), as the same user.
  const trendResult = await withTenant(session.ctx, (tx) => getCommissionTrend({ tx }, session.ctx, { month, branchId: params.branchId ?? undefined }));
  if (!trendResult.ok) throw new Error(`commission trend failed: ${trendResult.error.code}`);
  const header = <StatementsHeader month={month} currentMonth={currentMonth} statements={statements} trend={trendResult.data} branchId={isSales ? null : params.branchId} showDraft={!isSales} />;
  const monthText = t("monthLabel", { month: month.slice(5), year: month.slice(0, 4) });
  const buildable = branches.filter((b) => buildableBranchIds.includes(b.id) && (!params.branchId || b.id === params.branchId));
  const canExportMonth = !isSales && can(session, "read", "commission_statements");
  const exportBranchId = params.branchId ?? (branches.length === 1 ? branches[0].id : null);
  const problem = params.monthProblem ? (
    <p role="alert" className="text-sm text-destructive" data-testid="statement-month-problem">
      {t("monthProblem")}
    </p>
  ) : null;

  if (isSales) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        {heading}
        <p className="text-sm text-muted-foreground">{t("introMine")}</p>
        <StatementFilters month={month} months={pickerMonths(currentMonth, month)} branchId={null} branches={[]} />
        {problem}
        {header}
        {statements.length === 0 ? (
          <EmptyState title={t("list.empty.mineTitle")} description={t("list.empty.mineDescription")} />
        ) : (
          <StatementTable statements={statements} showSales={false} showBranch={branches.length > 1} showTotals={false} />
        )}
      </div>
    );
  }

  const canApproveLink = can(session, "read", "commission_statement_approval");
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        {canApproveLink ? (
          <Link href="/staff/commission/approvals" className="text-sm text-primary underline-offset-4 hover:underline" data-testid="statement-approvals-link">
            {t("list.approvalsLink")}
          </Link>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <StatementFilters month={month} months={pickerMonths(currentMonth, month)} branchId={params.branchId} branches={branches} />
      {problem}
      {header}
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
