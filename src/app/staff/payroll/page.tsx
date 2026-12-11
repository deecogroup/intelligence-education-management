import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, filterHref } from "@/components/charts/filter-bar";
import { DashboardPanel } from "@/components/charts/dashboard-panel";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { parsePayrollMonth, payrollMonthQuery } from "@/features/payroll/list-params";
import { listPayrollPeriods, listPayStatements } from "@/features/payroll/service";
import { listPayrollOverview } from "@/features/payroll/overview";
import { TREND_PERIODS } from "@/features/payroll/overview-chart";
import { rankTeachers } from "@/features/payroll/overview-model";
import { requireStaff } from "@/lib/auth";
import { allowedBranchIdsFor, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { FoldedData, PayrollDashboard } from "./payroll-dashboard";
import { TrendTable } from "./payroll-tables";
import { OpenPeriodDialog } from "./period-form";
import { PeriodList } from "./period-list";

// Payroll > periods (issue #142, defaults row 13; an analytics dashboard since #390). The owner, accountants and HR open,
// calculate and delete periods; branch managers read the counts of their branches; teachers and sales get the refusal page
// (403, audited) before anything is looked up. Tiles, trend and breakdowns describe the latest calculated period and the
// six before it (one grouped query, plus one for that period's statements, as the same user); `?month=YYYY-MM` filters the
// period table only. Desktop-first office screen, usable at 375 px.
export default function PayrollPage({ searchParams }: PageProps<"/staff/payroll">) {
  return (
    <Suspense fallback={<Loading />}>
      <PayrollContent searchParams={searchParams} />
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

async function PayrollContent({ searchParams }: Pick<PageProps<"/staff/payroll">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("payroll");
  const r = await getTranslations("reportDashboard");
  if (!(await checkPageAccess(session, "read", "teacher_pay"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const raw = await searchParams;
  const month = parsePayrollMonth(raw.month);
  const tableOpen = (Array.isArray(raw.table) ? raw.table[0] : raw.table) === "1";
  // Issue #326: the dashboard comes from one more grouped query as the same user (the last six calculated periods); the
  // latest one's statements give the teacher ranking (the same rows as its own page).
  const [result, overview, latest] = await withTenant(session.ctx, async (tx) => {
    const periods = await listPayrollPeriods({ tx }, session, { month });
    const over = await listPayrollOverview({ tx }, session, { limit: TREND_PERIODS });
    const first = over.ok ? over.data[0] : undefined;
    const statements = first ? await listPayStatements({ tx }, session, { periodId: first.id }) : null;
    return [periods, over, statements] as const;
  });
  if (!result.ok) throw new Error(`payroll periods failed: ${result.error.code}`);
  if (!overview.ok) throw new Error(`payroll overview failed: ${overview.error.code}`);
  if (latest && !latest.ok) throw new Error(`payroll statements failed: ${latest.error.code}`);
  const screen = result.data;
  const monthParts = month ? { month: Number(month.slice(5)), year: month.slice(0, 4) } : null;
  const periods = overview.data;
  const readable = new Set(allowedBranchIdsFor(session, "read", "teacher_pay"));
  const branches = periods.length > 0 ? (await listAllowedBranches(session)).filter((b) => readable.has(b.id)) : [];
  const tableHref = `${filterHref("/staff/payroll", { month, table: 1 })}#payroll-data`;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <DashboardHeader title={t("title")} subtitle={screen.canEdit ? t("subtitle") : t("subtitleReadOnly")} testId="payroll-header" />
        {screen.canEdit && <OpenPeriodDialog proposed={screen.proposed} />}
      </div>
      {periods.length > 0 ? (
        <PayrollDashboard
          periods={periods}
          mode="list"
          ranks={latest?.ok ? rankTeachers(latest.data.teachers) : []}
          branches={branches}
          compareBranches={branches.length > 1}
          tableHref={tableHref}
          moreTeachersHref={`/staff/payroll/${periods[0].id}?table=1#payroll-data`}
          help={<p>{screen.canEdit ? t("intro") : t("introReadOnly")}</p>}
        />
      ) : null}
      {monthParts ? (
        <p className="flex flex-wrap items-center gap-3 text-sm" data-testid="payroll-month-filter" data-month={month}>
          <span>{t("periods.monthFilter", monthParts)}</span>
          <Link href={`/staff/payroll${payrollMonthQuery(null)}`} className="inline-flex min-h-touch items-center underline underline-offset-4 lg:min-h-8" data-testid="payroll-month-filter-clear">
            {t("periods.monthFilterClear")}
          </Link>
        </p>
      ) : null}
      {screen.periods.length === 0 && monthParts ? (
        <EmptyState title={t("periods.emptyForMonthTitle", monthParts)} description={t("periods.emptyForMonthBody")} />
      ) : screen.periods.length === 0 ? (
        <EmptyState title={t("periods.emptyTitle")} description={screen.canEdit ? t("periods.emptyBody") : t("periods.emptyReadOnly")} />
      ) : (
        <DashboardPanel testId="payroll-periods" title={t("periods.title")}>
          <PeriodList periods={screen.periods} />
        </DashboardPanel>
      )}
      {periods.length > 0 ? (
        <FoldedData open={tableOpen} label={r("showTable")}>
          <TrendTable periods={periods} />
        </FoldedData>
      ) : null}
    </div>
  );
}
