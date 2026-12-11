import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { buildMoneyOverview } from "@/features/owner-overview/money-model";
import { MONEY_PAGE, moneyPickerMonths, parseMoneyParams } from "@/features/owner-overview/money-params";
import { getOverviewEarned, getOverviewFlows } from "@/features/owner-overview/money-service";
import { parseMoneyHidden } from "@/features/owner-overview/money-series";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { MoneyView } from "./money-view";

// Owner > Business performance > Money (issue #156, architecture.md §4 "Planned: owner money overview"): the
// money figures of the month and the last 12 months, chart-first. Owner, branch managers and accountants of
// their branches (`finance_reports`); sales, HR and teachers see a refusal (403, audited) before anything is
// looked up. Filters live in the URL (a plain GET form, so it works before JavaScript loads). No export and no
// audit of views: totals only, like the finance reports (defaults row 265).
export default function OwnerMoneyPage({ searchParams }: PageProps<"/staff/overview/money">) {
  return (
    <Suspense>
      <OwnerMoneyContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function OwnerMoneyContent({ searchParams }: Pick<PageProps<"/staff/overview/money">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("ownerOverview");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const todayIso = todayIn(zone);
  const currentMonth = monthOf(todayIso);
  const params = parseMoneyParams(raw, currentMonth);
  // Before any lookup: sales, HR and teachers, and a branch named in the URL that is not the user's, are refused and audited.
  if (!(await checkPageAccess(session, "read", "finance_reports", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
  const financeAllowed = new Set(allowedBranchIdsFor(session, "read", "finance_reports"));
  // Two parallel reads (one connection each): the earned months are the slow one; the rest is a fixed number of grouped queries.
  const [allBranches, earned, flows] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getOverviewEarned(tx, session.ctx, { branchIds, month: params.month })),
    withTenant(session.ctx, (tx) => getOverviewFlows(tx, session.ctx, { branchIds, month: params.month })),
  ]);
  const hide = parseMoneyHidden(raw.hide);
  // The picker and the comparison follow the branches this user may read finance figures for.
  const pickable = allBranches.filter((b) => financeAllowed.has(b.id));
  const covered = pickable.filter((b) => branchIds.includes(b.id));
  const overview = buildMoneyOverview({ month: params.month, currentMonth, branches: covered.map((b) => ({ id: b.id, name: b.name })), earned, flows });
  const tm = await getTranslations("ownerOverview.money");

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <h2 className="text-lg font-semibold" data-testid="money-section-title">
        {tm("title")}
      </h2>
      <p className="text-sm text-muted-foreground">{tm("intro")}</p>
      <form method="get" action={MONEY_PAGE} role="search" aria-label={tm("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="money-filters">
        {hide.length > 0 ? <input type="hidden" name="hide" value={hide.join(",")} /> : null}
        {pickable.length > 1 ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="money-branch">{tm("filters.branch")}</Label>
            <select id="money-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{tm("filters.branchAny")}</option>
              {pickable.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="money-month">{tm("filters.month")}</Label>
          <select id="money-month" name="month" defaultValue={params.month} className={nativeSelect}>
            {moneyPickerMonths(currentMonth).map((m) => (
              <option key={m} value={m}>
                {tm("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) })}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{tm("filters.apply")}</Button>
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="money-branch-problem">
          {tm("filters.branchProblem")}
        </p>
      ) : null}
      <MoneyView overview={overview} view={{ branchId: params.branchId, month: params.month, hide }} today={formatDate(todayIso)} />
    </div>
  );
}
