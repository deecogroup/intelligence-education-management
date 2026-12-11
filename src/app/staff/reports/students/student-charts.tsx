import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { GroupedBars, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { EmptyState } from "@/components/ui/empty-state";
import type { StudentReportKind } from "@/db/schema";
import { branchTotals, figureChanges, REASON_ORDER, type FigureKind, type StudentReport, type StudentReportFigures } from "@/features/student-reports/model";
import { studentReportListQuery, type LeavingReasonKey } from "@/features/student-reports/params";
import { STUDENT_REPORT_SERIES, visibleSeries, type StudentReportSeries } from "@/features/student-reports/series";
import { SeriesLegend } from "./series-legend";
import { StudentReportTables } from "./student-tables";

// Reports > Students (issue #300, ADR 0014): chart-first view. Summary cards with the change against
// the previous period, one combined monthly chart with every measure as a series (ADR 0014
// amendment 1; the series come from the registry), leavers by reason, a combined branch comparison
// (several branches only) and, folded away, the data tables as the text alternative. Server
// component, no client state; every figure and bar opens the student list behind it. No money anywhere.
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
  hidden,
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
  hidden: readonly FigureKind[];
}) {
  const t = useTranslations("studentReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const href = (kind: StudentReportKind, extra: { month?: string; reason?: LeavingReasonKey; branchId?: string | null } = {}) =>
    `${LIST}${studentReportListQuery({ kind, month: extra.month, leavingReason: extra.reason, branchId: extra.branchId === undefined ? selectedBranchId : extra.branchId, from, to, hide: hidden })}`;
  // A bar is a link only when it has students (GroupedBars / BarList): the accessible name says "open" only then.
  const barLabel = (a: { kind: string; month: string; branch: string; count: number }) => t(a.count > 0 ? "openList" : "listLabel", a);
  const tot = report.total;
  const hasData = STUDENT_REPORT_SERIES.some((s) => s.value(tot) > 0);
  const shown = visibleSeries(hidden);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.kind, label: t(`totals.${s.kind}`), shortLabel: t(`charts.seriesShort.${s.kind}`), color: s.color, pattern: s.pattern }));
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

  const trendGroups: ChartGroup[] = report.combined.map((c, i) => {
    const [y, m] = c.month.split("-");
    const withYear = i === 0 || m === "01";
    return {
      key: c.month,
      label: monthText(c.month),
      shortLabel: t(withYear ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(m), year: y.slice(2) }),
      cells: shown.map((s) => {
        const n = s.value(c);
        return {
          seriesKey: s.kind,
          value: n,
          href: href(s.listKind, { month: c.month }),
          ariaLabel: barLabel({ kind: t(`kinds.${s.kind}`), month: monthText(c.month), branch: scopeName, count: n }),
          testId: `student-report-bar-${s.kind}-${c.month}`,
        };
      }),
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
      ariaLabel: barLabel({ kind: `${t("kinds.left")} (${t(`reasons.${r}`)})`, month: t("period", { from: shortMonth(from), to: shortMonth(to) }), branch: scopeName, count: n }),
      testId: `student-report-bar-reason-${r}`,
    };
  });

  const branchGroups: ChartGroup[] = branchTotalsList.map((b) => ({
    key: b.branchId,
    label: b.branchName,
    cells: shown.map((s) => {
      const n = s.value(b);
      return {
        seriesKey: s.kind,
        value: n,
        href: href(s.listKind, { branchId: b.branchId }),
        ariaLabel: barLabel({ kind: t(`kinds.${s.kind}`), month: t("period", { from: shortMonth(from), to: shortMonth(to) }), branch: b.branchName, count: n }),
        testId: `student-report-bar-branch-${s.kind}-${b.branchId}`,
      };
    }),
  }));

  return (
    <>
      <section aria-labelledby="student-report-summary-title" className="flex flex-col gap-3" data-testid="student-report-totals">
        <h2 id="student-report-summary-title" className="text-lg font-semibold">
          {t("charts.summaryTitle")}
        </h2>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
          {STUDENT_REPORT_SERIES.map((sr: StudentReportSeries) => {
            const k = sr.kind;
            const n = sr.value(tot);
            return (
              <div key={k} className="min-w-0 rounded-lg border p-3">
                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <SeriesSwatch color={sr.color} pattern={sr.pattern} />
                  {t(`totals.${k}`)}
                </dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">
                  {n > 0 ? (
                    <Link
                      href={href(sr.listKind)}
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
            <SeriesLegend hidden={hidden} branchId={selectedBranchId} from={from} to={to} />
            <GroupedBars series={chartSeries} groups={trendGroups} layout="columns-from-lg" caption={t("charts.trendCaption")} testId="student-report-chart-trend" />
          </section>

          <section aria-labelledby="student-report-reasons-title" className="flex flex-col gap-3" data-testid="student-report-reasons">
            <h2 id="student-report-reasons-title" className="text-lg font-semibold">
              {t("sections.leavers")}
            </h2>
            <div className="lg:max-w-3xl">
              <BarList items={reasonItems} caption={t("totals.left")} testId="student-report-chart-reasons" />
            </div>
          </section>

          {compare ? (
            <section aria-labelledby="student-report-branches-title" className="flex flex-col gap-3" data-testid="student-report-branches">
              <h2 id="student-report-branches-title" className="text-lg font-semibold">
                {t("charts.branchesTitle")}
              </h2>
              <GroupedBars series={chartSeries} groups={branchGroups} layout="rows" caption={t("charts.branchesCaption")} testId="student-report-chart-branches" />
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
          <StudentReportTables report={report} from={from} to={to} selectedBranchId={selectedBranchId} showBranch={showBranch} hidden={hidden} />
        </div>
      </details>
    </>
  );
}
