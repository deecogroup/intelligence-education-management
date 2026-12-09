import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { financeQuery, monthOf, parseFinanceParams, reportMonths } from "@/features/finance-reports/params";
import { financeBranchIds, getEarnedOutstandingReport } from "@/features/finance-reports/service";
import { overdueQuery } from "@/features/follow-ups/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { EarnedOutstandingTable } from "./earned-outstanding-table";

// Reports > Finance > Earned and outstanding (issue #168): earned, received-not-earned and
// outstanding tuition at a month end per branch and course (#124), and overdue tuition by age with
// a link to the overdue list for each bucket (#118), with an Excel export. Office staff screen,
// desktop-first (a table), cards below lg. Owner, branch managers and accountants of their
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
  const totalItems: { key: string; label: string; value: string }[] = [
    { key: "earnedInPeriod", label: t("totals.earnedInPeriod"), value: formatVnd(report.total.earnedInPeriodVnd) },
    { key: "earnedToDate", label: t("totals.earnedToDate"), value: formatVnd(report.total.earnedToDateVnd) },
    { key: "paid", label: t("totals.paid"), value: formatVnd(report.total.paidVnd) },
    { key: "receivedNotEarned", label: t("totals.receivedNotEarned"), value: formatVnd(report.total.receivedNotEarnedVnd) },
    { key: "outstanding", label: t("totals.outstanding"), value: formatVnd(report.total.outstandingVnd) },
  ];
  const monthLabel = (m: string) => t("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const bucketLabel = (b: string) => t(`overdue.buckets.${b as "0-7"}`);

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

      <section aria-label={t("totals.label")} data-testid="earned-totals">
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          {totalItems.map((i) => (
            <div key={i.key} className="min-w-0 rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">{i.label}</dt>
              <dd className="text-base font-semibold break-words tabular-nums" data-testid={`earned-total-${i.key}`}>
                {i.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {report.rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      ) : (
        <EarnedOutstandingTable rows={report.rows} total={report.total} showBranch={showBranch} />
      )}
      {report.total.noPriceCount > 0 ? <p className="text-sm text-muted-foreground">{t("noPriceNote", { count: report.total.noPriceCount })}</p> : null}

      <section aria-labelledby="earned-overdue-title" className="flex flex-col gap-3" data-testid="earned-overdue">
        <h2 id="earned-overdue-title" className="text-lg font-semibold">
          {t("overdue.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("overdue.intro")}</p>
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {report.overdue.buckets.map((b) => (
            <li key={b.bucket}>
              <Link
                href={`/staff/tuition/overdue${overdueQuery({ branchId: params.branchId, bucket: b.bucket })}`}
                aria-label={t("overdue.openList", { bucket: bucketLabel(b.bucket) })}
                className="flex h-full min-w-0 flex-col gap-1 rounded-lg border p-3 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                data-testid={`earned-overdue-${b.bucket}`}
              >
                <span className="text-sm text-muted-foreground">{bucketLabel(b.bucket)}</span>
                <span className="text-base font-semibold break-words tabular-nums" data-testid={`earned-overdue-amount-${b.bucket}`}>
                  {formatVnd(b.amountVnd)}
                </span>
                <span className="text-sm tabular-nums" data-testid={`earned-overdue-students-${b.bucket}`}>
                  {t("overdue.bucketCounts", { students: b.studentCount, enrolments: b.enrolmentCount })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="text-sm font-medium tabular-nums" data-testid="earned-overdue-total">
          {report.overdue.total.enrolmentCount === 0
            ? t("overdue.none")
            : t("overdue.totalLine", { amount: formatVnd(report.overdue.total.amountVnd), students: report.overdue.total.studentCount })}
        </p>
      </section>
    </div>
  );
}
