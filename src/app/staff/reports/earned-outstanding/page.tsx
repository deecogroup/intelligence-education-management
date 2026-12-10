import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { parseEarnedHidden } from "@/features/finance-reports/earned-series";
import { financeQuery, monthOf, parseFinanceParams, reportMonths } from "@/features/finance-reports/params";
import { financeBranchIds, getEarnedOutstandingReport } from "@/features/finance-reports/service";
import { overdueQuery } from "@/features/follow-ups/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { EarnedCharts } from "./earned-charts";
import { EarnedOutstandingTable } from "./earned-outstanding-table";

// Reports > Finance > Earned and outstanding (issue #168): earned, received-not-earned and
// outstanding tuition at a month end per branch and course (#124), and overdue tuition by age with
// a link to the overdue list for each bucket (#118), with an Excel export. Office staff screen,
// desktop-first, chart-first since #323 (figure cards, six-month trend, overdue by age, courses ranked, branch
// comparison, the table folded away), cards below lg. Owner, branch managers and accountants of their
// branches; sales, HR and teachers see a refusal (403, audited) before anything is looked up.
// Filters live in the URL (a plain GET form, so it works before JavaScript loads).
export default function EarnedOutstandingPage({ searchParams }: PageProps<"/staff/reports/earned-outstanding">) {
  return (
    <Suspense>
      <EarnedOutstandingContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function EarnedOutstandingContent({ searchParams }: Pick<PageProps<"/staff/reports/earned-outstanding">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("earnedOutstanding");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  // The month list depends on today in the center's time zone, so the zone is read first.
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseFinanceParams(raw, currentMonth);
  // Before any lookup: sales, HR and teachers, and a branch named in the URL that is not the
  // user's, are refused and audited (issue #6, AC7).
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
  const [allBranches, report] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getEarnedOutstandingReport(tx, session.ctx, { branchIds, month: params.month })),
  ]);
  const branches = allBranches.filter((b) => financeAllowed.has(b.id));
  // The branch picker and branch column follow the branches this user may read finance reports
  // for, not every branch they hold (a role with finance at one branch sees neither).
  const showBranch = financeAllowed.size > 1;
  const exportHref = `/api/reports/earned-outstanding/export${financeQuery({ branchId: params.branchId, month: params.month })}`;
  const monthLabel = (m: string) => t("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const hide = parseEarnedHidden(raw.hide);
  const today = formatDate(todayIn(zone));
  const tableOpen = (Array.isArray(raw.table) ? raw.table[0] : raw.table) === "1";

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <Button asChild variant="outline">
          <a href={exportHref} data-testid="earned-export">
            <DownloadIcon aria-hidden />
            {t("exportButton")}
          </a>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <form
        method="get"
        action="/staff/reports/earned-outstanding"
        role="search"
        aria-label={t("filters.label")}
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        data-testid="earned-filters"
      >
        {hide.length > 0 ? <input type="hidden" name="hide" value={hide.join(",")} /> : null}
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="earned-branch">{t("filters.branch")}</Label>
            <select id="earned-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="earned-month">{t("filters.month")}</Label>
          <select id="earned-month" name="month" defaultValue={params.month} className={nativeSelect}>
            {reportMonths(currentMonth).map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="earned-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      <p className="text-sm font-medium" data-testid="earned-as-of">
        {t("asOf", { date: formatDate(report.monthEnd) })}
      </p>

      {report.rows.length === 0 ? (
        <>
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
          {report.overdue.total.enrolmentCount > 0 ? (
            <p className="text-sm font-medium tabular-nums" data-testid="earned-overdue-total">
              <Link href={`/staff/tuition/overdue${overdueQuery({ branchId: params.branchId })}`} className="underline underline-offset-4">
                {t("overdue.totalLine", { amount: formatVnd(report.overdue.total.amountVnd), students: report.overdue.total.studentCount })}
              </Link>
            </p>
          ) : null}
        </>
      ) : (
        <EarnedCharts
          report={report}
          view={{ branchId: params.branchId, month: params.month, currentMonth, hide }}
          currentMonth={currentMonth}
          today={today}
          showBranch={showBranch}
          tableOpen={tableOpen}
          tables={<EarnedOutstandingTable rows={report.rows} total={report.total} showBranch={showBranch} />}
        />
      )}
    </div>
  );
}
