import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { DashboardHeader, FilterBar } from "@/components/charts/filter-bar";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { withTenant, withTenantSnapshot } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { COSTS_PAGE, costsExtras } from "@/features/owner-overview/margin-chart";
import { buildMarginOverview } from "@/features/owner-overview/margin-model";
import { getMarginCourseNames, getOverviewMargin, teachingMarginAccess } from "@/features/owner-overview/margin-service";
import { overviewPickerMonths, overviewQuery, parseOverviewParams } from "@/features/owner-overview/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, auditPageRefusal, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { ForbiddenError } from "@/lib/permissions/map";
import { OwnerAlertPanel } from "@/components/owner-alerts/alert-panel";
import { loadOwnerAlertPanel } from "@/features/owner-alerts/panel";
import { OverviewTabs } from "../overview-tabs";
import { CostsView } from "./costs-view";

// Owner > Business performance > Costs and margin (issue #159, ADR 0024, architecture.md "Migrated: known costs and teaching margin"):
// teacher pay, commission, message costs and the teaching margin of the month and the last 12 months, by branch and by course. The owner
// always; a branch manager or accountant only when the tenant setting reports.teaching_margin_roles names the role (default: nobody), and
// then only for their branches. HR, sales and teachers, and a role the setting leaves out, get the refusal (403 on the API side; here the
// page shows it) and one `permission.denied` entry, before any figure is read: the whole page is refused, not shown without the margin,
// because its other figures add up to the margin. The database refuses the same roles again (42501 teaching_margin_role). Filters live in
// the URL (a plain GET form). Every figure comes from one REPEATABLE READ snapshot.
export default function OwnerCostsPage({ searchParams }: PageProps<"/staff/overview/costs">) {
  return (
    <Suspense fallback={<CostsSkeleton />}>
      <OwnerCostsContent searchParams={searchParams} />
    </Suspense>
  );
}

function CostsSkeleton() {
  const r = useTranslations("reportDashboard");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardSkeleton label={r("loading")} tiles={5} />
    </div>
  );
}

const PAGE = "mx-auto flex w-full max-w-6xl flex-col gap-3 rounded-2xl bg-muted/40 p-3 lg:gap-4 lg:p-5";

async function OwnerCostsContent({ searchParams }: Pick<PageProps<"/staff/overview/costs">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("ownerOverview");
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const todayIso = todayIn(zone);
  const currentMonth = monthOf(todayIso);
  const params = parseOverviewParams(raw, currentMonth);

  const refused = async (hint?: string) => (
    <div className={PAGE}>
      <DashboardHeader title={t("title")} />
      <ForbiddenState hint={hint} />
    </div>
  );
  // The role first (and a branch named in the URL that is not the user's): HR, sales and teachers are refused and audited.
  if (!(await checkPageAccess(session, "read", "teaching_margin", params.branchId))) return refused();
  // Then the tenant setting: a branch manager or accountant the setting leaves out is refused the same way, before any figure is read.
  const access = await withTenant(session.ctx, (tx) => teachingMarginAccess(tx, session.ctx));
  if (!access) {
    await auditPageRefusal(new ForbiddenError({ ctx: session, action: "read", resource: "teaching_margin", branchId: params.branchId, reason: "role" }));
    return refused(t("costs.forbiddenHint"));
  }

  const scope = await getBranchScope();
  const marginAllowed = new Set(allowedBranchIdsFor(session, "read", "teaching_margin"));
  const financeAllowed = new Set(allowedBranchIdsFor(session, "read", "finance_reports"));
  const readable = (id: string) => marginAllowed.has(id) && financeAllowed.has(id);
  const branchIds = (params.branchId ? [params.branchId] : [...scope.branchIds]).filter(readable);
  const q = { branchIds, month: params.month };
  // One REPEATABLE READ snapshot for every figure (#603), read one after the other. The owner alerts panel (#161, behind FEATURE_OWNER_ALERTS)
  // sits at the top of every overview section page.
  const [allBranches, [flows, courseNames], alerts] = await Promise.all([
    listAllowedBranches(session),
    withTenantSnapshot(session.ctx, async (tx) => {
      const f = await getOverviewMargin(tx, session.ctx, q);
      const names = await getMarginCourseNames(tx, f, params.month);
      return [f, names] as const;
    }),
    loadOwnerAlertPanel(session, params.branchId),
  ]);
  const pickable = allBranches.filter((b) => readable(b.id));
  const covered = pickable.filter((b) => branchIds.includes(b.id));
  const overview = buildMarginOverview({ month: params.month, currentMonth, branches: covered.map((b) => ({ id: b.id, name: b.name })), flows, courseNames });
  const tm = await getTranslations("ownerOverview.costs");
  const r = await getTranslations("reportDashboard");
  const scopeName = params.branchId ? (covered[0]?.name ?? "") : pickable.length > 1 ? r("allBranches").toLowerCase() : (covered[0]?.name ?? "");

  return (
    <div className={PAGE}>
      <DashboardHeader title={t("title")} subtitle={tm("subtitle")} testId="costs-header" />
      <OverviewTabs session={session} current="costs" query={overviewQuery({ branchId: params.branchId, month: params.month === currentMonth ? null : params.month })} />
      <FilterBar
        action={COSTS_PAGE}
        label={r("filterLabel")}
        presets={[]}
        presetsLabel={r("presetsLabel")}
        period={{
          label: tm("filters.month"),
          name: "month",
          value: params.month,
          options: overviewPickerMonths(currentMonth).map((m) => ({ value: m, label: tm("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) }) })),
        }}
        branch={pickable.length > 1 ? { label: r("branch"), allLabel: r("allBranches"), value: params.branchId, options: pickable.map((b) => ({ id: b.id, name: b.name })) } : undefined}
        applyLabel={r("apply")}
        testId="costs-filters"
      />
      {pickable.length === 1 ? (
        <p className="text-sm text-muted-foreground" data-testid="costs-scope">
          {tm("scope", { branch: pickable[0].name })}
        </p>
      ) : null}
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="costs-branch-problem">
          {tm("filters.branchProblem")}
        </p>
      ) : null}
      {alerts && <OwnerAlertPanel items={alerts.items} settings={alerts.settings} />}
      <CostsView overview={overview} extras={costsExtras(flows, params.month, branchIds)} scopeName={scopeName} view={{ branchId: params.branchId, month: params.month }} />
    </div>
  );
}
