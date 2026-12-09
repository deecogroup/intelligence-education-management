import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { EmptyState } from "@/components/ui/empty-state";
import type { StudentReportKind } from "@/db/schema";
import { branchTotals, figureChanges, REASON_ORDER, type FigureKind, type StudentReport, type StudentReportFigures } from "@/features/student-reports/model";
import { studentReportListQuery, type LeavingReasonKey } from "@/features/student-reports/params";
import { StudentReportTables } from "./student-tables";

// Reports > Students (issue #300, ADR 0014): chart-first view. Summary cards with the change against
// the previous period, a monthly trend per measure, leavers by reason, a branch comparison (several
// branches only) and, folded away, the data tables as the text alternative. Server component, no
// client state; every figure and bar opens the student list behind it. No money anywhere.
const KINDS: readonly FigureKind[] = ["new", "renewal", "returning", "left"];
const countOf = (f: StudentReportFigures, k: FigureKind) => (k === "new" ? f.newCount : k === "renewal" ? f.renewalCount : k === "returning" ? f.returningCount : f.leftCount);
const LIST = "/staff/reports/students/list";

export function StudentReportCharts({
  report,
  previousTotal,
  from,
  to,
  previousFrom,
  previousTo,
  currentMonth,
  selectedBranchId,
  selectedBranchName,
  showBranch,
}: {
  report: StudentReport;
  previousTotal: StudentReportFigures;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  currentMonth: string;
  selectedBranchId: string | null;
  selectedBranchName: string | null;
  showBranch: boolean;
}) {
  const t = useTranslations("studentReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const href = (kind: StudentReportKind, extra: { month?: string; reason?: LeavingReasonKey; branchId?: string | null } = {}) =>
    `${LIST}${studentReportListQuery({ kind, month: extra.month, leavingReason: extra.reason, branchId: extra.branchId === undefined ? selectedBranchId : extra.branchId, from, to })}`;
  const tot = report.total;
  const hasData = KINDS.some((k) => countOf(tot, k) > 0);
  const changes = figureChanges(tot, previousTotal);
  const allBranches = t("allBranches");
  const scopeName = selectedBranchName ?? allBranches;
  const branchTotalsList = branchTotals(report);
  const compare = showBranch && selectedBranchId === null && branchTotalsList.length > 1;

  const changeText = (k: FigureKind): ReactNode => {
    const c = changes[k];
    if (c.changePercent === null) return c.change === 0 ? t("charts.changeNone") : t("charts.previousZero");
    if (c.change === 0) return t("charts.changeNone");
    // The arrow is decoration: screen readers get the words only.
    return c.change > 0 ? (
      <>
        <span aria-hidden="true">▲ </span>
        {t("charts.changeUp", { change: c.change, percent: c.changePercent })}
      </>
    ) : (
      <>
        <span aria-hidden="true">▼ </span>
        {t("charts.changeDown", { change: Math.abs(c.change), percent: Math.abs(c.changePercent) })}
      </>
    );
  };

  const trendItems = (k: FigureKind): BarListItem[] =>
    report.combined.map((c, i) => {
      const [y, m] = c.month.split("-");
      const withYear = i === 0 || m === "01";
      const n = countOf(c, k);
      return {
        key: c.month,
        label: monthText(c.month),
        shortLabel: t(withYear ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(m), year: y.slice(2) }),
        value: n,
        href: href(k, { month: c.month }),
        ariaLabel: t("openList", { kind: t(`kinds.${k}`), month: monthText(c.month), branch: scopeName, count: n }),
        testId: `student-report-bar-${k}-${c.month}`,
      };
    });

  const reasonItems: BarListItem[] = REASON_ORDER.map((r) => {
    const n = tot.leftByReason[r];
    const percent = tot.leftCount > 0 ? Math.round((n * 100) / tot.leftCount) : 0;
    return {
      key: r,
      label: t(`reasons.${r}`),
      value: n,
      valueText: t("charts.share", { count: n, percent }),
      href: href("left", { reason: r }),
      ariaLabel: t("openList", { kind: `${t("kinds.left")} (${t(`reasons.${r}`)})`, month: t("period", { from: shortMonth(from), to: shortMonth(to) }), branch: scopeName, count: n }),
      testId: `student-report-bar-reason-${r}`,
    };
  });

  const branchItems = (k: FigureKind): BarListItem[] =>
    branchTotalsList.map((b) => {
      const n = countOf(b, k);
      return {
        key: b.branchId,
        label: b.branchName,
        value: n,
        href: href(k, { branchId: b.branchId }),
        ariaLabel: t("openList", { kind: t(`kinds.${k}`), month: t("period", { from: shortMonth(from), to: shortMonth(to) }), branch: b.branchName, count: n }),
        testId: `student-report-bar-branch-${k}-${b.branchId}`,
      };
    });

  return (
    <>
      <section aria-labelledby="student-report-summary-title" className="flex flex-col gap-3" data-testid="student-report-totals">
        <h2 id="student-report-summary-title" className="text-lg font-semibold">
          {t("charts.summaryTitle")}
        </h2>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {KINDS.map((k) => {
            const n = countOf(tot, k);
            return (
              <div key={k} className="min-w-0 rounded-lg border p-3">
                <dt className="text-xs text-muted-foreground">{t(`totals.${k}`)}</dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">
                  {n > 0 ? (
                    <Link
                      href={href(k)}
                      aria-label={t("openList", { kind: t(`kinds.${k}`), month: t("period", { from: shortMonth(from), to: shortMonth(to) }), branch: scopeName, count: n })}
                      data-testid={`student-report-summary-link-${k}`}
                      className="inline-flex min-h-touch items-center rounded-md underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8"
                    >
                      <span data-testid={`student-report-total-${k}`}>{n}</span>
                    </Link>
                  ) : (
                    <span data-testid={`student-report-total-${k}`}>{n}</span>
                  )}
                </dd>
                <dd className="mt-1 text-xs text-muted-foreground" data-testid={`student-report-change-${k}`}>
                  {changeText(k)}
                </dd>
              </div>
            );
          })}
        </dl>
        <p className="text-xs text-muted-foreground">
          <span data-testid="student-report-previous-period">{t("charts.previousPeriod", { from: shortMonth(previousFrom), to: shortMonth(previousTo) })}</span>
          {to === currentMonth ? (
            <span className="block" data-testid="student-report-current-month-note">
              {t("charts.currentMonthOpen")}
            </span>
          ) : null}
        </p>
      </section>

      {hasData ? (
        <>
          <section aria-labelledby="student-report-trend-title" className="flex flex-col gap-3" data-testid="student-report-trend">
            <h2 id="student-report-trend-title" className="text-lg font-semibold">
              {t("charts.trendTitle")}
            </h2>
            <div className="grid gap-4 lg:grid-cols-2">
              {KINDS.map((k) => (
                <BarList key={k} items={trendItems(k)} layout="columns-from-lg" tone={k === "left" ? "neutral" : "primary"} caption={t(`totals.${k}`)} testId={`student-report-chart-trend-${k}`} />
              ))}
            </div>
          </section>

          <section aria-labelledby="student-report-reasons-title" className="flex flex-col gap-3" data-testid="student-report-reasons">
            <h2 id="student-report-reasons-title" className="text-lg font-semibold">
              {t("sections.leavers")}
            </h2>
            <div className="lg:max-w-3xl">
              <BarList items={reasonItems} layout="rows" tone="neutral" caption={t("totals.left")} testId="student-report-chart-reasons" />
            </div>
          </section>

          {compare ? (
            <section aria-labelledby="student-report-branches-title" className="flex flex-col gap-3" data-testid="student-report-branches">
              <h2 id="student-report-branches-title" className="text-lg font-semibold">
                {t("charts.branchesTitle")}
              </h2>
              <div className="grid gap-4 lg:grid-cols-2">
                {KINDS.map((k) => (
                  <BarList key={k} items={branchItems(k)} layout="rows" tone={k === "left" ? "neutral" : "primary"} caption={t(`totals.${k}`)} testId={`student-report-chart-branches-${k}`} />
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : (
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      )}

      <details className="group" data-testid="student-report-data">
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">
          {t("charts.showTable")}
        </summary>
        <div className="mt-4 flex flex-col gap-6">
          <StudentReportTables report={report} from={from} to={to} selectedBranchId={selectedBranchId} showBranch={showBranch} />
        </div>
      </details>
    </>
  );
}
