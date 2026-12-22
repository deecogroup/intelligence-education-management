import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { DashboardSkeleton, PanelGrid } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, filterHref, periodPresets } from "@/components/charts/filter-bar";
import { cashQuery, parseCashParams } from "@/features/finance-reports/cash-params";
import { previousMonthRange } from "@/features/finance-reports/pay-commission-chart";
import { payCommissionBranchIds, payCommissionQuery, payrollDrillHref } from "@/features/finance-reports/pay-commission-params";
import type { DrillKind } from "@/features/finance-reports/series";
import { getPayCommissionPeople, recordPayCommissionPeopleView } from "@/features/finance-reports/pay-commission-people-service";
import { getPayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import { monthOf } from "@/features/finance-reports/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { can } from "@/lib/permissions/map";
import { PayCommissionDashboard, type DrillHref } from "./pay-commission-charts";
import { PeopleBarPanel, PeopleTable } from "./pay-commission-people";
import { CommissionTable, PayTable } from "./pay-commission-tables";

// Reports > Finance > Pay and commission (issue #170): approved teacher pay and commission per month
// and branch, drafts shown apart as "Tạm tính" and never added to approved figures. Owner, branch
// managers (their branches), accountants and HR (pay only; commission is not even read for HR).
// Sales and teachers see a refusal (403, audited) before anything is looked up. Filters live in the
// URL (a plain GET form). The per-person panels write a view audit entry (months and counts only).
// Reports > Finance > Pay and commission (issue #170, an analytics dashboard since #387): approved teacher pay and commission
// per month and branch, drafts shown apart as "Tạm tính" / "Bản nháp" and never added to approved figures. Owner, branch
// managers (their branches), accountants and HR (pay only; commission is not even read for HR).
// Sales and teachers see a refusal (403, audited) before anything is looked up. Filters live in the URL (period presets
// `months=1|3|6|12`, or an older `from`/`to`; branch picker). The per-person panels write a view audit entry (months and counts only).
export default function PayCommissionPage({ searchParams }: PageProps<"/staff/reports/pay-commission">) {
  return (
    <Suspense fallback={<Loading />}>
      <PayCommissionContent searchParams={searchParams} />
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

async function PayCommissionContent({ searchParams }: Pick<PageProps<"/staff/reports/pay-commission">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("payCommissionReport");
  const r = await getTranslations("reportDashboard");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseCashParams(raw, currentMonth);
  // Before any lookup: sales and teachers, and a branch named in the URL that is not the user's.
  if (!(await checkPageAccess(session, "read", "pay_report", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = payCommissionBranchIds(session, params.branchId, scope.branchIds);
  const payAllowed = new Set(allowedBranchIdsFor(session, "read", "pay_report"));
  // The previous period of the same length feeds the change on the tiles (totals only): the same
  // service, as the same user, so HR never reads commission and a branch manager only their branches.
  const prevRange = previousMonthRange(params.from, params.to);
  const view = await beginPageView();
  const [allBranches, [report, previous, people]] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const range = { branchIds, from: params.from, to: params.to };
      const out = await Promise.all([getPayCommissionReport(tx, session.ctx, range), getPayCommissionReport(tx, session.ctx, { branchIds, ...prevRange })]);
      // A panel the caller may not see per person is null (and was never read); the view audit follows what is shown.
      const people = await getPayCommissionPeople(tx, session.ctx, range);
      // The dashboard (and so the panels) shows only when the report has something; the empty state shows no person.
      const [r0] = out;
      const shown = r0.pay.total.approvedStatementCount + r0.pay.total.draftStatementCount + r0.pay.total.unpricedLineCount > 0 || (r0.commission !== null && r0.commission.total.approvedStatementCount + r0.commission.total.draftStatementCount + r0.commission.total.unfiledLineCount > 0);
      if (shown) await recordPayCommissionPeopleView(tx, people, view);
      return [...out, people] as const;
    }),
  ]);
  const branches = allBranches.filter((b) => payAllowed.has(b.id));
  const showBranch = payAllowed.size > 1;
  const exportHref = `/api/reports/pay-commission/export${cashQuery({ branchId: params.branchId, from: params.from, to: params.to })}`;
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const commission = report.commission;
  const unpriced = report.pay.total.unpricedLineCount;
  const hasPay = report.pay.total.approvedStatementCount + report.pay.total.draftStatementCount + unpriced > 0;
  const hasCommission = commission !== null && commission.total.approvedStatementCount + commission.total.draftStatementCount + commission.total.unfiledLineCount > 0;
  const peopleHref = (anchor: string) => `${filterHref("/staff/reports/pay-commission", { branch: params.branchId, ...(params.months ? { months: params.months } : { from: params.from, to: params.to }), table: 1 })}#${anchor}`;
  const canPayroll = can(session, "read", "teacher_pay");
  const canStatements = can(session, "read", "commission_statements");
  const canCommission = can(session, "read", "commission");
  const tableOpen = (Array.isArray(raw.table) ? raw.table[0] : raw.table) === "1";
  // Drill-down: the month's statements or commission lines, only where the caller may open that list.
  const hrefOf: DrillHref = (kind: NonNullable<DrillKind>, month, branchId) => {
    // The payroll list filters by month only, so a per-branch figure is plain text unless that branch is all the caller reads.
    if (kind === "payroll-periods") return payrollDrillHref({ canPayroll, month, branchId, readableBranchIds: allowedBranchIdsFor(session, "read", "teacher_pay") });
    const query = payCommissionQuery({ branchId }).replace(/^\?/, "");
    const q = `?month=${month}${query ? `&${query}` : ""}`;
    if (kind === "commission-statements") return canStatements ? `/staff/commission/statements${q}` : null;
    return canCommission ? `/staff/commission${q}` : null;
  };
  const presets = periodPresets(
    "/staff/reports/pay-commission",
    { branch: params.branchId },
    params.months,
    { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") },
  );

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardHeader title={t("title")} subtitle={t("subtitle")} asOf={t("period", { from: shortMonth(report.from), to: shortMonth(report.to) })} testId="pc-header" />
      <FilterBar
        action="/staff/reports/pay-commission"
        label={r("filterLabel")}
        testId="pc-filters"
        presets={presets}
        presetsLabel={r("presetsLabel")}
        branch={showBranch ? { label: t("filters.branch"), allLabel: t("filters.branchAny"), value: params.branchId, options: branches } : undefined}
        hidden={params.months ? { months: params.months } : { from: params.from, to: params.to }}
        applyLabel={r("apply")}
        actions={
          <Button asChild variant="outline">
            <a href={exportHref} data-testid="pc-export">
              <DownloadIcon aria-hidden />
              {t("exportButton")}
            </a>
          </Button>
        }
      />
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="pc-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      {canPayroll || (commission !== null && canStatements) ? (
        <div className="flex flex-wrap gap-4 text-sm">
          {canPayroll ? (
            <Link href="/staff/payroll" className="inline-flex min-h-touch items-center underline-offset-4 hover:underline lg:min-h-8">
              {t("links.payroll")}
            </Link>
          ) : null}
          {commission !== null && canStatements ? (
            <Link href="/staff/commission/statements" className="inline-flex min-h-touch items-center underline-offset-4 hover:underline lg:min-h-8">
              {t("links.commission")}
            </Link>
          ) : null}
        </div>
      ) : null}
      {unpriced > 0 ? (
        <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="pc-unpriced-warning">
          {t("unpricedWarning")}
        </p>
      ) : null}
      {hasPay || hasCommission ? (
        <PayCommissionDashboard
          report={report}
          previous={previous}
          showBranch={showBranch}
          view={{ branchId: params.branchId, from: params.from, to: params.to, months: params.months }}
          hrefOf={hrefOf}
          currentMonth={currentMonth}
          tableOpen={tableOpen}
          people={
            people.pay || people.commission ? (
              <PanelGrid testId="pc-people">
                {people.pay ? <PeopleBarPanel panel={people.pay} viewAllHref={peopleHref("pc-people-pay-table")} /> : null}
                {people.commission ? <PeopleBarPanel panel={people.commission} viewAllHref={peopleHref("pc-people-commission-table")} /> : null}
              </PanelGrid>
            ) : null
          }
          tables={
            <>
              <section aria-labelledby="pc-pay-title" className="flex flex-col gap-2" data-testid="pc-section-pay">
                <h3 id="pc-pay-title" className="text-sm font-semibold">
                  {t("pay.title")}
                </h3>
                <PayTable months={report.months} branches={report.branches} pay={report.pay} />
              </section>
              {commission !== null ? (
                <section aria-labelledby="pc-commission-title" className="flex flex-col gap-2" data-testid="pc-section-commission">
                  <h3 id="pc-commission-title" className="text-sm font-semibold">
                    {t("commission.title")}
                  </h3>
                  <CommissionTable months={report.months} branches={report.branches} commission={commission} />
                </section>
              ) : null}
              {people.pay ? <PeopleTable panel={people.pay} /> : null}
              {people.commission ? <PeopleTable panel={people.commission} /> : null}
            </>
          }
        />
      ) : (
        <EmptyState title={t("empty.title")} description={commission !== null ? t("empty.description") : t("empty.descriptionPayOnly")} />
      )}
    </div>
  );
}
