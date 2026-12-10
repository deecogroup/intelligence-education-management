import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { getCommissionSummary, listCommissionLines } from "@/features/commission/service";
import { parseHidden } from "@/features/commission/series";
import { branchFigures, hasFigures, monthlyFigures, ownMonthlyFigures, type TrendView } from "@/features/commission/trend";
import { getCommissionTrend } from "@/features/commission/trend-service";
import { commissionQuery, parseCommissionParams, pickerMonths } from "@/features/commission/params";
import { monthOfDate } from "@/features/commission/form";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { can, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { CommissionFilters } from "./commission-filters";
import { CommissionLines } from "./commission-lines";
import { CommissionTeam } from "./commission-team";
import { BranchCompare, OwnTrend, PersonRanking, TeamTrend } from "./overview-charts";
import { Folded } from "./overview-parts";
import { BranchTable, MonthlyTable, OwnMonthlyTable, PersonTable } from "./overview-tables";
import { OwnCards, TeamCards } from "./overview-cards";

// Commission (issue #152, slice D). Sales: "My commission", the running total for a month (phone
// first), a month picker and their own lines. Owner, branch managers and accountants: commission per
// salesperson and branch (desktop first), a branch filter, a drill-down to one salesperson's lines
// (?salesUserId=) and a link to the unassigned payments. HR and teachers, a salesperson asking for
// someone else's lines and a branch that is not the user's get the refusal page (403, audited) before
// anything is looked up. Filters live in the URL (a plain GET form).
export default function CommissionPage({ searchParams }: PageProps<"/staff/commission">) {
  return (
    <Suspense>
      <CommissionContent searchParams={searchParams} />
    </Suspense>
  );
}

async function CommissionContent({ searchParams }: Pick<PageProps<"/staff/commission">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("commission");
  const isSales = session.role === "sales";
  const params = parseCommissionParams(await searchParams);
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{isSales ? t("titleMine") : t("title")}</h1>;
  // A salesperson's own rows are filtered by owner: say whose, so asking for another is refused as "own".
  const subjectUserId = params.salesUserId ?? (isSales ? session.userId : undefined);
  if (!(await checkPageAccess(session, "read", "commission", params.branchId, { subjectUserId }))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOfDate(todayIn(zone));
  const input = { month: params.month, branchId: params.branchId ?? undefined };
  // The trend is one read for the whole range of six months (never one per month), as the same user.
  const [branches, summaryResult, trendResult, linesResult] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getCommissionSummary({ tx }, session.ctx, input)),
    withTenant(session.ctx, (tx) => getCommissionTrend({ tx }, session.ctx, input)),
    // Sales always see their lines; the others only for a drilled-down salesperson.
    isSales || params.salesUserId
      ? withTenant(session.ctx, (tx) => listCommissionLines({ tx }, session.ctx, { ...input, salesUserId: params.salesUserId ?? undefined }))
      : Promise.resolve(null),
  ]);
  if (!summaryResult.ok) throw new Error(`commission summary failed: ${summaryResult.error.code}`);
  if (!trendResult.ok) throw new Error(`commission trend failed: ${trendResult.error.code}`);
  const summary = summaryResult.data;
  const trend = trendResult.data;
  const view: TrendView = { month: summary.month, currentMonth, branchId: isSales ? null : params.branchId, hide: isSales ? [] : parseHidden((await searchParams).hide) };
  const salesProblem = linesResult !== null && !linesResult.ok && linesResult.error.code === "commission.sales_user_invalid";
  if (linesResult && !linesResult.ok && !salesProblem) throw new Error(`commission lines failed: ${linesResult.error.code}`);
  const lines = linesResult?.ok ? linesResult.data.lines : [];
  const months = pickerMonths(currentMonth, summary.month);
  const monthText = t("monthLabel", { month: summary.month.slice(5), year: summary.month.slice(0, 4) });
  const pending = summary.pendingCount > 0 ? (
    <p role="status" className="rounded-md border border-dashed p-3 text-sm text-muted-foreground" data-testid="commission-pending">
      {t("pending", { count: summary.pendingCount })}
    </p>
  ) : null;
  const problems = (
    <>
      {params.monthProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="commission-month-problem">
          {t("monthProblem")}
        </p>
      ) : null}
      {salesProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="commission-sales-problem">
          {t("salesProblem")}
        </p>
      ) : null}
    </>
  );

  if (isSales) {
    const own = ownMonthlyFigures(trend);
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        {heading}
        <p className="text-sm text-muted-foreground">{t("introMine")}</p>
        <CommissionFilters action="/staff/commission" month={summary.month} months={months} branchId={null} branches={[]} />
        {problems}
        <OwnCards summary={summary} figures={own} monthText={monthText} currentMonth={currentMonth} />
        {pending}
        <OwnTrend figures={own} view={view} />
        <section aria-labelledby="commission-lines-title" className="flex flex-col gap-3">
          <h2 id="commission-lines-title" className="text-lg font-semibold">
            {t("lines.title")}
          </h2>
          {lines.length === 0 ? <EmptyState title={t("lines.empty.title")} description={t("lines.empty.description")} /> : <CommissionLines lines={lines} />}
        </section>
        <Folded id="cm-data" testId="cm-data">
          <OwnMonthlyTable figures={own} currentMonth={currentMonth} />
        </Folded>
      </div>
    );
  }

  const drilledName = params.salesUserId ? summary.rows.find((r) => r.salesUserId === params.salesUserId)?.salesName : undefined;
  const canSeeUnassigned = can(session, "read", "commission_unassigned");
  const hidden: Record<string, string> = { ...(params.salesUserId ? { salesUserId: params.salesUserId } : {}), ...(view.hide.length ? { hide: view.hide.join(",") } : {}) };
  const figures = monthlyFigures(trend);
  const empty = summary.rows.length === 0 && !hasFigures(figures, ["approved", "draft", "unfiled"]);
  // The branch comparison: more than one branch in view (the user holds several and none is picked), never for one.
  const compareBranches = !params.branchId && branches.length > 1 ? branchFigures(trend, summary.month, branches.map((b) => b.id)).map((f, i) => ({ ...f, name: branches[i].name })) : [];
  const showBranchOnRank = !params.branchId && branches.length > 1;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        {canSeeUnassigned ? (
          <Link href={`/staff/commission/unassigned${commissionQuery({ month: summary.month, branchId: params.branchId })}`} className="text-sm text-primary underline-offset-4 hover:underline" data-testid="commission-unassigned-link">
            {t("unassignedLink")}
          </Link>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">{t("introTeam")}</p>
      <CommissionFilters action="/staff/commission" month={summary.month} months={months} branchId={params.branchId} branches={branches} hidden={hidden} />
      {problems}
      <TeamCards summary={summary} figures={figures} branchId={params.branchId} monthText={monthText} />
      {pending}
      {empty ? null : (
        <>
          <TeamTrend figures={figures} view={view} />
          {summary.rows.length > 0 ? (
            <div className={compareBranches.length > 1 ? "grid grid-cols-1 gap-6 lg:grid-cols-2" : undefined}>
              <PersonRanking rows={summary.rows} trend={trend} view={view} showBranch={showBranchOnRank} />
              {compareBranches.length > 1 ? <BranchCompare branches={compareBranches} view={view} /> : null}
            </div>
          ) : null}
        </>
      )}
      <Folded id="cm-data" testId="cm-data">
        {empty ? null : <MonthlyTable figures={figures} currentMonth={currentMonth} />}
        {summary.rows.length > 0 ? <PersonTable rows={summary.rows} trend={trend} month={summary.month} /> : null}
        {compareBranches.length > 1 ? <BranchTable branches={compareBranches} /> : null}
        <section aria-labelledby="commission-team-title" className="flex flex-col gap-3">
          <h3 id="commission-team-title" className="text-base font-semibold">
            {t("team.title")}
          </h3>
          {summary.rows.length === 0 ? (
            <EmptyState title={t("team.empty.title")} description={t("team.empty.description")} />
          ) : (
            <CommissionTeam summary={summary} linesHref={(r) => `/staff/commission${commissionQuery({ month: summary.month, branchId: params.branchId, salesUserId: r.salesUserId })}`} />
          )}
        </section>
      </Folded>
      {params.salesUserId && !salesProblem ? (
        <section id="commission-lines" aria-labelledby="commission-lines-title" className="flex scroll-mt-4 flex-col gap-3" data-testid="commission-drilldown">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="commission-lines-title" className="text-lg font-semibold">
              {drilledName ? t("lines.titleFor", { name: drilledName }) : t("lines.title")}
            </h2>
            <Link href={`/staff/commission${commissionQuery({ month: summary.month, branchId: params.branchId })}`} className="text-sm text-primary underline-offset-4 hover:underline">
              {t("team.back")}
            </Link>
          </div>
          {lines.length === 0 ? <EmptyState title={t("lines.empty.title")} /> : <CommissionLines lines={lines} />}
        </section>
      ) : null}
    </div>
  );
}
