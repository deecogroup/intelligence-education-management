import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { DashboardHeader, FilterBar } from "@/components/charts/filter-bar";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { withTenant, withTenantSnapshot } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { buildMoneyOverview } from "@/features/owner-overview/money-model";
import { MONEY_PAGE, moneyPickerMonths, moneyQuery, parseMoneyParams } from "@/features/owner-overview/money-params";
import { getOverviewEarned, getOverviewFlows } from "@/features/owner-overview/money-service";
import { parseMoneyHidden } from "@/features/owner-overview/money-series";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { OwnerAlertPanel } from "@/components/owner-alerts/alert-panel";
import { loadOwnerAlertPanel } from "@/features/owner-alerts/panel";
import { OverviewTabs } from "../overview-tabs";
import { MoneyView } from "./money-view";

// Owner > Business performance > Money (issue #156, architecture.md §4 "Planned: owner money overview"): the
// money figures of the month and the last 12 months, chart-first. Owner, branch managers and accountants of
// their branches (`finance_reports`); sales, HR and teachers see a refusal (403, audited) before anything is
// looked up. Filters live in the URL (a plain GET form, so it works before JavaScript loads). No export and no
// audit of views: totals only, like the finance reports (defaults row 283).
export default function OwnerMoneyPage({ searchParams }: PageProps<"/staff/overview/money">) {
  return (
    <Suspense fallback={<MoneySkeleton />}>
      <OwnerMoneyContent searchParams={searchParams} />
    </Suspense>
  );
}

function MoneySkeleton() {
  const r = useTranslations("reportDashboard");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardSkeleton label={r("loading")} tiles={4} />
    </div>
  );
}

const PAGE = "mx-auto flex w-full max-w-6xl flex-col gap-3 rounded-2xl bg-muted/40 p-3 lg:gap-4 lg:p-5";

async function OwnerMoneyContent({ searchParams }: Pick<PageProps<"/staff/overview/money">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("ownerOverview");
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const todayIso = todayIn(zone);
  const currentMonth = monthOf(todayIso);
  const params = parseMoneyParams(raw, currentMonth);
  // Only the time zone is read before this check: sales, HR and teachers, and a branch named in the URL that is not the user's, are refused and audited.
  if (!(await checkPageAccess(session, "read", "finance_reports", params.branchId))) {
    return (
      <div className={PAGE}>
        <DashboardHeader title={t("title")} />
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
  const financeAllowed = new Set(allowedBranchIdsFor(session, "read", "finance_reports"));
  // One REPEATABLE READ snapshot for every figure, so earned tuition, cash, refunds, discounts and overdue agree even if
  // a payment is recorded meanwhile (#603). Sequential: statements share one connection.
  const [allBranches, [earned, flows], alerts] = await Promise.all([
    listAllowedBranches(session),
    withTenantSnapshot(session.ctx, async (tx) => {
      const e = await getOverviewEarned(tx, session.ctx, { branchIds, month: params.month });
      const f = await getOverviewFlows(tx, session.ctx, { branchIds, month: params.month });
      return [e, f] as const;
    }),
    loadOwnerAlertPanel(session, params.branchId),
  ]);
  const hide = parseMoneyHidden(raw.hide);
  // The picker and the comparison follow the branches this user may read finance figures for.
  const pickable = allBranches.filter((b) => financeAllowed.has(b.id));
  const covered = pickable.filter((b) => branchIds.includes(b.id));
  const overview = buildMoneyOverview({ month: params.month, currentMonth, branches: covered.map((b) => ({ id: b.id, name: b.name })), earned, flows });
  const tm = await getTranslations("ownerOverview.money");
  const r = await getTranslations("reportDashboard");

  return (
    <div className={PAGE}>
      <DashboardHeader title={t("title")} subtitle={tm("subtitle")} asOf={tm("asOf", { date: formatDate(todayIso) })} testId="money-header" />
      <OverviewTabs session={session} current="money" query={moneyQuery({ branchId: params.branchId, month: params.month === currentMonth ? null : params.month })} />
      <FilterBar
        action={MONEY_PAGE}
        label={r("filterLabel")}
        presets={[]}
        presetsLabel={r("presetsLabel")}
        period={{
          label: tm("filters.month"),
          name: "month",
          value: params.month,
          options: moneyPickerMonths(currentMonth).map((m) => ({ value: m, label: tm("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) }) })),
        }}
        branch={pickable.length > 1 ? { label: r("branch"), allLabel: r("allBranches"), value: params.branchId, options: pickable.map((b) => ({ id: b.id, name: b.name })) } : undefined}
        hidden={{ hide: hide.join(",") }}
        applyLabel={r("apply")}
        testId="money-filters"
      />
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="money-branch-problem">
          {tm("filters.branchProblem")}
        </p>
      ) : null}
      {alerts && <OwnerAlertPanel items={alerts.items} settings={alerts.settings} />}
      <MoneyView overview={overview} view={{ branchId: params.branchId, month: params.month, hide }} today={formatDate(todayIso)} />
    </div>
  );
}
