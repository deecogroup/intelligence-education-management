import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { parsePayrollMonth, payrollMonthQuery } from "@/features/payroll/list-params";
import { listPayrollOverview } from "@/features/payroll/overview";
import { TREND_PERIODS } from "@/features/payroll/overview-chart";
import { parseHidden } from "@/features/payroll/overview-series";
import { listPayrollPeriods } from "@/features/payroll/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { OpenPeriodDialog } from "./period-form";
import { PayrollTrend } from "./payroll-charts";
import { PeriodList } from "./period-list";

// Payroll → periods (issue #142, defaults row 13). The owner, accountants and HR open, calculate and delete periods;
// branch managers read the counts of their branches; teachers and sales get the refusal page (403, audited) before
// anything is looked up. Desktop-first office screen, usable at 375 px.
export default function PayrollPage({ searchParams }: PageProps<"/staff/payroll">) {
  return (
    <Suspense>
      <PayrollContent searchParams={searchParams} />
    </Suspense>
  );
}

async function PayrollContent({ searchParams }: Pick<PageProps<"/staff/payroll">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("payroll");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_pay"))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const raw = await searchParams;
  const month = parsePayrollMonth(raw.month);
  // Issue #326: the charts come from one more grouped query as the same user (the last six calculated periods).
  const [result, overview] = await withTenant(session.ctx, async (tx) => [await listPayrollPeriods({ tx }, session, { month }), await listPayrollOverview({ tx }, session, { limit: TREND_PERIODS })] as const);
  if (!result.ok) throw new Error(`payroll periods failed: ${result.error.code}`);
  if (!overview.ok) throw new Error(`payroll overview failed: ${overview.error.code}`);
  const screen = result.data;
  const hidden = parseHidden(raw.hide);
  const monthParts = month ? { month: Number(month.slice(5)), year: month.slice(0, 4) } : null;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        {screen.canEdit && <OpenPeriodDialog proposed={screen.proposed} />}
      </div>
      <p className="max-w-prose text-sm text-muted-foreground">{screen.canEdit ? t("intro") : t("introReadOnly")}</p>
      {overview.data.length > 0 ? <PayrollTrend periods={overview.data} hidden={hidden} month={month} /> : null}
      {monthParts ? (
        <p className="flex flex-wrap items-center gap-3 text-sm" data-testid="payroll-month-filter" data-month={month}>
          <span>{t("periods.monthFilter", monthParts)}</span>
          <Link href={`/staff/payroll${hidden.length > 0 ? `?hide=${hidden.join(",")}` : payrollMonthQuery(null)}`} className="inline-flex min-h-touch items-center underline underline-offset-4 lg:min-h-8" data-testid="payroll-month-filter-clear">
            {t("periods.monthFilterClear")}
          </Link>
        </p>
      ) : null}
      {screen.periods.length === 0 && monthParts ? (
        <EmptyState title={t("periods.emptyForMonthTitle", monthParts)} description={t("periods.emptyForMonthBody")} />
      ) : screen.periods.length === 0 ? (
        <EmptyState title={t("periods.emptyTitle")} description={screen.canEdit ? t("periods.emptyBody") : t("periods.emptyReadOnly")} />
      ) : (
        <PeriodList periods={screen.periods} />
      )}
    </div>
  );
}
