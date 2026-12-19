import { DownloadIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { previousMonthRange } from "@/features/finance-reports/pay-commission-chart";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { parsePromotionParams, promotionQuery } from "@/features/promotion-reports/params";
import { promotionReportsEnabled } from "@/features/promotion-reports/flag";
import { getPromotionReport, getPromotionTotals } from "@/features/promotion-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { PromotionCharts } from "./promotion-charts";
import { PromotionDetails, PromotionTables } from "./promotion-tables";

// Reports > Promotions (issue #166): discounts per month by type and branch, referrals recorded, enrolled and rewarded,
// and how often each promotion was used, chart-first (docs/specs/reports.md) with the tables folded and an Excel export.
// Owner, branch managers and accountants of their branches; sales, HR and teachers see a refusal (403, audited) before
// anything is looked up. Behind FEATURE_PROMOTION_REPORTS (off: not found). Filters live in the URL (a plain GET form).
export default function PromotionReportPage({ searchParams }: PageProps<"/staff/reports/promotions">) {
  return (
    <Suspense fallback={<Loading />}>
      <PromotionReportContent searchParams={searchParams} />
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

async function PromotionReportContent({ searchParams }: Pick<PageProps<"/staff/reports/promotions">, "searchParams">) {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!promotionReportsEnabled()) notFound();
  const t = await getTranslations("promotionReport");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parsePromotionParams(raw, currentMonth);
  // Before any lookup: sales, HR and teachers, and a branch named in the URL that is not the user's, are refused and audited.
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
  const filters = { type: params.type, promotionId: params.promotionId, ref: params.ref };
  const prevRange = previousMonthRange(params.from, params.to);
  const [allBranches, [report, previous]] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) =>
      Promise.all([
        getPromotionReport(tx, session.ctx, { branchIds, from: params.from, to: params.to }, filters),
        // The previous period feeds the change on the cards: the same service, as the same user, aggregates only.
        getPromotionTotals(tx, session.ctx, { branchIds, ...prevRange }),
      ]),
    ),
  ]);
  const branches = allBranches.filter((b) => financeAllowed.has(b.id));
  const showBranch = financeAllowed.size > 1;
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const r = await getTranslations("reportDashboard");
  const path = "/staff/reports/promotions";
  // Presets drop from/to and the drill-down filters and keep the branch; the branch form keeps the resolved range.
  const presets = periodPresets(path, { branch: params.branchId }, params.months, { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") });
  const exportBase = { branchId: params.branchId, from: params.from, to: params.to };
  const exportHref = (part: string | null) => `/api/reports/promotions/export${promotionQuery({ ...exportBase, report: part })}`;
  const tableSuffix = (promotionQuery({ branchId: params.branchId, from: params.from, to: params.to, type: filters.type, promotionId: filters.promotionId, ref: filters.ref }) === "" ? "?" : "&") + "table=1";
  const hasData = report.total.discountCount + report.total.recorded > 0;
  const view = { branchId: params.branchId, from: params.from, to: params.to };
  const promotionName = filters.promotionId ? (report.promotions.find((p) => p.promotionId === filters.promotionId)?.name ?? t("promotionUnknown")) : null;
  const active = filters.type ? t(`types.${filters.type}`) : filters.ref ? t(`steps.${filters.ref}`) : promotionName ? t("filters.promotion", { name: promotionName }) : null;
  // A drill-down shows only the list it is about: a type or promotion opens discounts, a referral step opens referrals.
  const showDiscounts = !filters.ref;
  const showReferrals = !filters.type && !filters.promotionId;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardHeader title={t("title")} subtitle={t("subtitle")} asOf={t("period", { from: shortMonth(report.from), to: shortMonth(report.to) })} testId="promo-header" />
      <FilterBar
        action={path}
        label={r("filterLabel")}
        testId="promo-filters"
        presets={presets}
        presetsLabel={r("presetsLabel")}
        hidden={params.months ? { months: params.months } : { from: params.from, to: params.to }}
        branch={showBranch ? { label: t("filters.branch"), allLabel: t("filters.branchAny"), value: params.branchId, options: branches } : undefined}
        applyLabel={r("apply")}
        actions={
          <Button asChild variant="outline">
            <a href={exportHref(null)} data-testid="promo-export">
              <DownloadIcon aria-hidden />
              {t("exportButton")}
            </a>
          </Button>
        }
      />
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="promo-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      {active ? (
        <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="promo-active-filter">
          <span>{t("filters.active", { what: active })}</span>
          <a href={`${path}${promotionQuery({ branchId: params.branchId, from: params.from, to: params.to })}`} className="min-h-touch content-center font-medium text-primary-text underline-offset-2 hover:underline lg:min-h-8" data-testid="promo-clear-filter">
            {t("filters.clear")}
          </a>
        </p>
      ) : null}
      {hasData ? null : <EmptyState title={t("empty.title")} description={t("empty.description")} />}
      {hasData ? (
        <PromotionCharts
          rows={report.rows}
          total={report.total}
          previous={previous.total}
          promotions={report.promotions}
          branches={report.rows.filter((x) => x.branchId !== null).map((x) => ({ id: x.branchId as string, name: x.branchName })).filter((b, i, all) => all.findIndex((o) => o.id === b.id) === i)}
          showBranch={showBranch}
          view={view}
          currentMonth={currentMonth}
          tableOpen={(Array.isArray(raw.table) ? raw.table[0] : raw.table) === "1"}
          tableHref={`${path}${promotionQuery({ branchId: params.branchId, from: params.from, to: params.to, type: filters.type, promotionId: filters.promotionId, ref: filters.ref })}${tableSuffix}#promo-data`}
          tables={<PromotionTables rows={report.rows} total={report.total} promotions={report.promotions} currentMonth={currentMonth} />}
        />
      ) : null}
      {hasData ? (
        <PromotionDetails
          discounts={showDiscounts ? report.details.discounts : null}
          referrals={showReferrals ? report.details.referrals : null}
          truncated={report.details.truncated}
          showBranch={showBranch}
          exportHrefs={{ discounts: exportHref("discounts"), referrals: exportHref("referrals") }}
        />
      ) : null}
    </div>
  );
}
