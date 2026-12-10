import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { cashQuery, parseCashParams } from "@/features/finance-reports/cash-params";
import { previousMonthRange } from "@/features/finance-reports/pay-commission-chart";
import { payCommissionBranchIds, payCommissionQuery, payrollDrillHref } from "@/features/finance-reports/pay-commission-params";
import { parseHiddenSeries, type ReportSection } from "@/features/finance-reports/series";
import { getPayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import { monthOf, reportMonths } from "@/features/finance-reports/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { can } from "@/lib/permissions/map";
import { CommissionCharts, PayCharts, type DrillHref } from "./pay-commission-charts";

// Reports > Finance > Pay and commission (issue #170): approved teacher pay and commission per month
// and branch, drafts shown apart as "Tạm tính" and never added to approved figures. Owner, branch
// managers (their branches), accountants and HR (pay only; commission is not even read for HR).
// Sales and teachers see a refusal (403, audited) before anything is looked up. Filters live in the
// URL (a plain GET form). No view audit: aggregates, no personal data (like the cash report).
export default function PayCommissionPage({ searchParams }: PageProps<"/staff/reports/pay-commission">) {
  return (
    <Suspense>
      <PayCommissionContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function PayCommissionContent({ searchParams }: Pick<PageProps<"/staff/reports/pay-commission">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("payCommissionReport");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseCashParams(raw, currentMonth);
  // Before any lookup: sales and teachers, and a branch named in the URL that is not the user's.
  if (!(await checkPageAccess(session, "read", "pay_report", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = payCommissionBranchIds(session, params.branchId, scope.branchIds);
  const payAllowed = new Set(allowedBranchIdsFor(session, "read", "pay_report"));
  // The previous period of the same length feeds the change on the figure cards (totals only): the same
  // service, as the same user, so HR never reads commission and a branch manager only their branches.
  const prevRange = previousMonthRange(params.from, params.to);
  const [allBranches, [report, previous]] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) =>
      Promise.all([getPayCommissionReport(tx, session.ctx, { branchIds, from: params.from, to: params.to }), getPayCommissionReport(tx, session.ctx, { branchIds, ...prevRange })]),
    ),
  ]);
  const branches = allBranches.filter((b) => payAllowed.has(b.id));
  const showBranch = payAllowed.size > 1;
  const exportHref = `/api/reports/pay-commission/export${cashQuery({ branchId: params.branchId, from: params.from, to: params.to })}`;
  const monthLabel = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const months = reportMonths(currentMonth);
  const commission = report.commission;
  const unpriced = report.pay.total.unpricedLineCount;
  const hasPay = report.pay.total.approvedStatementCount + report.pay.total.draftStatementCount + unpriced > 0;
  const hasCommission = commission !== null && commission.total.approvedStatementCount + commission.total.draftStatementCount + commission.total.unfiledLineCount > 0;
  const canPayroll = can(session, "read", "teacher_pay");
  const canStatements = can(session, "read", "commission_statements");
  const canCommission = can(session, "read", "commission");
  const sections: ReportSection[] = commission !== null ? ["pay", "commission"] : ["pay"];
  const hide = parseHiddenSeries((await searchParams).hide, sections);
  const view = { branchId: params.branchId, from: params.from, to: params.to, hide };
  // Drill-down: the month's statements or commission lines, only where the caller may open that list.
  const hrefOf: DrillHref = (kind, month, branchId) => {
    // The payroll list filters by month only, so a per-branch figure is plain text unless that branch is all the caller reads.
    if (kind === "payroll-periods") return payrollDrillHref({ canPayroll, month, branchId, readableBranchIds: allowedBranchIdsFor(session, "read", "teacher_pay") });
    const query = payCommissionQuery({ branchId }).replace(/^\?/, "");
    const q = `?month=${month}${query ? `&${query}` : ""}`;
    if (kind === "commission-statements") return canStatements ? `/staff/commission/statements${q}` : null;
    return canCommission ? `/staff/commission${q}` : null;
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <Button asChild variant="outline">
          <a href={exportHref} data-testid="pc-export">
            <DownloadIcon aria-hidden />
            {t("exportButton")}
          </a>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{commission !== null ? t("intro") : t("introPayOnly")}</p>
      <form method="get" action="/staff/reports/pay-commission" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="pc-filters">
        {hide.length > 0 ? <input type="hidden" name="hide" value={hide.join(",")} /> : null}
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="pc-branch">{t("filters.branch")}</Label>
            <select id="pc-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {(["from", "to"] as const).map((name) => (
          <div key={name} className="col-span-1 flex flex-col gap-1.5">
            <Label htmlFor={`pc-${name}`}>{t(`filters.${name}`)}</Label>
            <select id={`pc-${name}`} name={name} defaultValue={params[name]} className={nativeSelect}>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </div>
        ))}
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="pc-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium" data-testid="pc-period">
          {t("period", { from: shortMonth(report.from), to: shortMonth(report.to) })}
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          {canPayroll ? (
            <Link href="/staff/payroll" className="underline-offset-4 hover:underline">
              {t("links.payroll")}
            </Link>
          ) : null}
          {commission !== null && canStatements ? (
            <Link href="/staff/commission/statements" className="underline-offset-4 hover:underline">
              {t("links.commission")}
            </Link>
          ) : null}
        </div>
      </div>
      {unpriced > 0 ? (
        <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="pc-unpriced-warning">
          {t("unpricedWarning")}
        </p>
      ) : null}
      {hasPay || hasCommission ? null : <EmptyState title={t("empty.title")} description={commission !== null ? t("empty.description") : t("empty.descriptionPayOnly")} />}
      {hasPay ? <PayCharts report={report} previous={previous} showBranch={showBranch} scope={view} hrefOf={hrefOf} currentMonth={currentMonth} /> : null}
      {hasCommission ? <CommissionCharts report={report} previous={previous} showBranch={showBranch} scope={view} hrefOf={hrefOf} currentMonth={currentMonth} /> : null}
    </div>
  );
}
