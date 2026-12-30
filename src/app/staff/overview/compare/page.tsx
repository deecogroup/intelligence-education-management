import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { DashboardHeader, FilterBar, type Preset } from "@/components/charts/filter-bar";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { withTenant, withTenantSnapshot } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { visibleFigures } from "@/features/owner-overview/compare-figures";
import type { CompareDrills, CompareExtremes, CompareRow } from "@/features/owner-overview/compare-model";
import { COMPARE_BY, GROUP_FIGURES, type CompareBy } from "@/features/owner-overview/compare-group-figures";
import { compareDefaultBy, compareQuery, COMPARE_PAGE, parseCompareParams } from "@/features/owner-overview/compare-params";
import { comparisonOf, getComparisonFlows, getGroupComparisonFlows, groupComparisonOf } from "@/features/owner-overview/compare-service";
import { zaloFigureEnabled } from "@/features/owner-overview/flag";
import { overviewPickerMonths } from "@/features/owner-overview/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, can, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { OverviewTabs } from "../overview-tabs";
import { CompareView } from "./compare-view";

// Owner > Business performance > Branch comparison (issue #160, architecture.md "Planned: owner branch comparison"): every
// branch on one figure of one month, ranked, with the best and worst marked, and the table as an Excel file. Owner, branch
// managers and accountants of their branches (`finance_reports`); sales, HR and teachers see a refusal (403, audited) before
// anything is looked up. Someone with one branch gets the page with a short note, not a refusal (defaults row 386). Filters
// live in the URL (a plain GET form). No commission amount, rate or teacher pay is ever read onto this page. Views are not
// audited (totals only, defaults row 283); the file is (`finance_report.exported`).
export default function OwnerComparePage({ searchParams }: PageProps<"/staff/overview/compare">) {
  return (
    <Suspense fallback={<CompareSkeleton />}>
      <OwnerCompareContent searchParams={searchParams} />
    </Suspense>
  );
}

function CompareSkeleton() {
  const r = useTranslations("reportDashboard");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardSkeleton label={r("loading")} tiles={0} />
    </div>
  );
}

const PAGE = "mx-auto flex w-full max-w-6xl flex-col gap-3 rounded-2xl bg-muted/40 p-3 lg:gap-4 lg:p-5";

async function OwnerCompareContent({ searchParams }: Pick<PageProps<"/staff/overview/compare">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("ownerOverview");
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const todayIso = todayIn(zone);
  const currentMonth = monthOf(todayIso);
  // Someone with one branch compares courses by default (defaults row 463); `by=branch` typed in the address keeps the note of row 386.
  const defaultBy = compareDefaultBy(allowedBranchIdsFor(session, "read", "finance_reports").length);
  const flags = { zaloLinking: zaloFigureEnabled() };
  const params = parseCompareParams(raw, currentMonth, defaultBy, flags);
  const by = params.by;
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
  const tm = await getTranslations("ownerOverview.compare");
  const r = await getTranslations("reportDashboard");
  const allBranches = await listAllowedBranches(session);
  // The picker, the rows and the file follow the branches this user may read finance figures for.
  const pickable = allBranches.filter((b) => financeAllowed.has(b.id));
  const covered = pickable.filter((b) => branchIds.includes(b.id)).map((b) => ({ id: b.id, name: b.name }));
  // One snapshot for every figure of the view; the course and level views read only their four figures (issue #505).
  let figures: { key: string; unit: "vnd" | "count" | "percent" | "months"; better: "higher" | "lower"; labelKey: string }[];
  let comparison: { rows: CompareRow[]; extremes: CompareExtremes; drills: CompareDrills };
  let leftWithoutCourse = 0;
  if (by === "branch") {
    const flows = await withTenantSnapshot(session.ctx, (tx) => getComparisonFlows(tx, session.ctx, { branchIds, month: params.month }));
    const visible = visibleFigures((resource) => can(session, "read", resource), flags);
    figures = visible;
    comparison = comparisonOf(flows, { month: params.month, currentMonth, branches: covered, figures: visible });
  } else {
    const flows = await withTenantSnapshot(session.ctx, (tx) => getGroupComparisonFlows(tx, session.ctx, { branchIds, month: params.month, by }));
    figures = GROUP_FIGURES.filter((f) => can(session, "read", f.resource));
    comparison = groupComparisonOf(flows, { by, month: params.month, branchId: params.branchId, noLevelLabel: tm("noLevel") });
    leftWithoutCourse = flows.students.leftWithoutCourse;
  }
  const exportQuery = compareQuery({ by, defaultBy, branchId: params.branchId, month: params.month, figure: params.figure, sort: params.sort, dir: params.dir });
  // The switch: links (a plain GET, no script). Someone with one branch gets no "branches" choice unless they asked for it.
  const switchable: CompareBy[] = COMPARE_BY.filter((b) => b !== "branch" || pickable.length > 1 || by === "branch");
  const switchPresets: Preset[] = switchable.map((b) => ({ key: b, label: tm(`by.${b}`), href: `${COMPARE_PAGE}${compareQuery({ by: b, defaultBy, branchId: params.branchId, month: params.month })}`, active: b === by }));

  return (
    <div className={PAGE}>
      <DashboardHeader title={t("title")} subtitle={by === "branch" ? tm("subtitle") : tm(`group.${by}.subtitle`)} asOf={by === "branch" ? tm(flags.zaloLinking ? "asOfWithZalo" : "asOf", { date: formatDate(todayIso) }) : undefined} testId="compare-header" />
      <OverviewTabs session={session} current="compare" query={compareQuery({ branchId: params.branchId, month: params.month === currentMonth ? null : params.month })} />
      <FilterBar
        action={COMPARE_PAGE}
        label={r("filterLabel")}
        presets={switchPresets}
        presetsLabel={tm("by.label")}
        period={{
          label: tm("filters.month"),
          name: "month",
          value: params.month,
          options: overviewPickerMonths(currentMonth).map((m) => ({ value: m, label: tm("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) }) })),
        }}
        extra={{ label: tm("filters.figure"), name: "figure", value: params.figure, options: figures.map((f) => ({ value: f.key, label: tm(`figures.${f.labelKey}` as never) })) }}
        branch={pickable.length > 1 ? { label: r("branch"), allLabel: r("allBranches"), value: params.branchId, options: pickable.map((b) => ({ id: b.id, name: b.name })) } : undefined}
        hidden={{ by: by === defaultBy ? "" : by, sort: params.sort === params.figure ? "" : params.sort }}
        applyLabel={r("apply")}
        testId="compare-filters"
      />
      {pickable.length === 1 && by === "branch" ? (
        <p className="text-sm text-muted-foreground" role="note" data-testid="compare-need-two">
          {tm("needTwo", { branch: pickable[0].name })}
        </p>
      ) : null}
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="compare-branch-problem">
          {tm("filters.branchProblem")}
        </p>
      ) : null}
      <CompareView
        rows={comparison.rows}
        extremes={comparison.extremes}
        drills={comparison.drills}
        figures={figures}
        leftWithoutCourse={leftWithoutCourse}
        view={{ by, defaultBy, branchId: params.branchId, month: params.month, figure: params.figure, sort: params.sort, dir: params.dir, sorted: params.sorted }}
        currentMonth={currentMonth}
        exportHref={comparison.rows.length ? `/api/overview/compare/export${exportQuery}` : null}
      />
    </div>
  );
}
