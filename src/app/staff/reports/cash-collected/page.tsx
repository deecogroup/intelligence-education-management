import { DownloadIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { cashQuery, parseCashParams } from "@/features/finance-reports/cash-params";
import { getCashReport } from "@/features/finance-reports/cash-service";
import { monthOf, reportMonths } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { CashDetails, CashTables } from "./cash-tables";

// Reports > Finance > Cash collected, refunds, transfers and pauses (issue #167): per month and
// branch (and combined) the cash collected by method, refunds, the money carried by transfers
// (not cash) and the pauses, with the lists behind them and an Excel export. Office staff screen,
// desktop-first (tables), cards below lg. Owner, branch managers and accountants of their
// branches; sales, HR and teachers see a refusal (403, audited) before anything is looked up.
// Filters live in the URL (a plain GET form, so it works before JavaScript loads).
export default function CashCollectedPage({ searchParams }: PageProps<"/staff/reports/cash-collected">) {
  return (
    <Suspense>
      <CashCollectedContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function CashCollectedContent({ searchParams }: Pick<PageProps<"/staff/reports/cash-collected">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("cashReport");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseCashParams(raw, currentMonth);
  // Before any lookup: sales, HR and teachers, and a branch named in the URL that is not the
  // user's, are refused and audited (issue #6, AC7).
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
  const [allBranches, report] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => getCashReport(tx, session.ctx, { branchIds, from: params.from, to: params.to })),
  ]);
  const branches = allBranches.filter((b) => financeAllowed.has(b.id));
  // The branch picker and branch column follow the branches this user may read finance reports
  // for, not every branch they hold (a role with finance at one branch sees neither).
  const showBranch = financeAllowed.size > 1;
  const exportHref = `/api/reports/cash-collected/export${cashQuery({ branchId: params.branchId, from: params.from, to: params.to })}`;
  const monthLabel = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const months = reportMonths(currentMonth);
  const totalItems: { key: string; label: string; value: string }[] = [
    { key: "collected", label: t("totals.collected"), value: formatVnd(report.total.collectedVnd) },
    { key: "refund", label: t("totals.refund"), value: formatVnd(report.total.refundVnd) },
    { key: "net", label: t("totals.net"), value: formatVnd(report.total.netVnd) },
    { key: "transferOut", label: t("totals.transferOut"), value: formatVnd(report.total.transferOutVnd) },
    { key: "transferIn", label: t("totals.transferIn"), value: formatVnd(report.total.transferInVnd) },
    { key: "pausesStarted", label: t("totals.pausesStarted"), value: String(report.total.pausesStarted) },
  ];
  const hasData =
    report.total.paymentCount + report.total.refundCount + report.total.transferOutCount + report.total.transferInCount + report.total.pausesStarted + report.total.pausesEnded > 0 ||
    report.details.pauses.length > 0;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <Button asChild variant="outline">
          <a href={exportHref} data-testid="cash-export">
            <DownloadIcon aria-hidden />
            {t("exportButton")}
          </a>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <form method="get" action="/staff/reports/cash-collected" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="cash-filters">
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="cash-branch">{t("filters.branch")}</Label>
            <select id="cash-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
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
            <Label htmlFor={`cash-${name}`}>{t(`filters.${name}`)}</Label>
            <select id={`cash-${name}`} name={name} defaultValue={params[name]} className={nativeSelect}>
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
        <p role="alert" className="text-sm text-destructive" data-testid="cash-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      <p className="text-sm font-medium" data-testid="cash-period">
        {t("period", { from: shortMonth(report.from), to: shortMonth(report.to) })}
      </p>

      <section aria-label={t("totals.label")} data-testid="cash-totals">
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          {totalItems.map((i) => (
            <div key={i.key} className="min-w-0 rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">{i.label}</dt>
              <dd className="text-base font-semibold break-words tabular-nums" data-testid={`cash-total-${i.key}`}>
                {i.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {hasData ? null : <EmptyState title={t("empty.title")} description={t("empty.description")} />}
      <CashTables rows={report.rows} total={report.total} />
      <CashDetails refunds={report.details.refunds} transfers={report.details.transfers} pauses={report.details.pauses} truncated={report.details.truncated} showBranch={showBranch} />
    </div>
  );
}
