import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, type PeriodChange } from "@/components/charts/figures";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { EmptyState } from "@/components/ui/empty-state";
import { balanceTile, branchRanking, courseRanking, flowTiles, reasonRanking, trendSeries } from "@/features/student-reports/chart";
import type { CourseCount, HeadcountPoint, StudentReport, StudentReportFigures } from "@/features/student-reports/model";
import { studentReportListQuery } from "@/features/student-reports/params";
import { STUDENT_CHART_SERIES, STUDENT_REPORT_SERIES } from "@/features/student-reports/series";

// Reports > Students as an analytics dashboard (issue #384, docs/design/report-dashboards.md): tiles with a change chip and a
// sparkline over the period's months (students on the books, new enrolments, leavers, paused), a trend line of new
// enrolments and leavers (the two flows, when of similar size; headcount is a balance, so a tile), breakdown panels
// (leavers by reason, new enrolments by course and by branch) and the tables folded away as the text alternative.
// Synchronous server component, no client state, so a render test covers it without a database. Every figure comes from
// the same permitted rows as the tables and the export; no money anywhere.
const LIST = "/staff/reports/students/list";
const TOP_COURSES = 5;
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

type Props = {
  report: StudentReport;
  previousTotal: StudentReportFigures;
  /** Month ends from the month before `from` to `to` (the first is the previous period's closing balance). */
  headcount: HeadcountPoint[];
  /** The user may read pauses at every branch in scope; otherwise there is no Bảo lưu tile (pauses are restricted data). */
  showPaused: boolean;
  newByCourse: CourseCount[];
  from: string;
  to: string;
  currentMonth: string;
  selectedBranchId: string | null;
  showBranch: boolean;
  tables: ReactNode;
  tableOpen: boolean;
  /** This report with the table section open (`?table=1`), keeping the branch and range. */
  tableHref: string;
};

export function StudentDashboard({ report, previousTotal, headcount, showPaused, newByCourse, from, to, currentMonth, selectedBranchId, showBranch, tables, tableOpen, tableHref }: Props) {
  const t = useTranslations("studentReport");
  const r = useTranslations("reportDashboard");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const range = t("period", { from: shortMonth(from), to: shortMonth(to) });
  const href = (kind: "new" | "renewal" | "returning" | "left", extra: { month?: string; reason?: Parameters<typeof studentReportListQuery>[0]["leavingReason"]; branchId?: string | null } = {}) =>
    `${LIST}${studentReportListQuery({ kind, month: extra.month, leavingReason: extra.reason, branchId: extra.branchId === undefined ? selectedBranchId : extra.branchId, from, to })}`;
  const tot = report.total;
  const flows = flowTiles(report, previousTotal);
  const studying = balanceTile(headcount, (p) => p.studying);
  const paused = balanceTile(headcount, (p) => p.paused);
  const hasData = STUDENT_REPORT_SERIES.some((s) => s.value(tot) > 0) || studying.value > 0 || studying.spark.some((v) => v > 0);
  const scopeName = (id: string | null) => (id === null ? t("allBranches") : (report.rows.find((x) => x.branchId === id)?.branchName ?? t("allBranches")));
  const countText = (n: number) => t("tiles.count", { count: n });
  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: number.format(v[0]), to: number.format(v[v.length - 1]) });
  const delta = (c: PeriodChange, moreIsBetter: boolean | null): KpiDelta => {
    const x = changeText(c);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const sign = x.kind === "up" ? "+" : "−";
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign, percent: number.format(x.percent) }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", { amount: countText(x.change), percent: number.format(x.percent) }),
      tone: deltaTone(x.kind, moreIsBetter),
    };
  };

  // Trend: new enrolments and leavers per month; a series far smaller than the other stays a tile (reports.md section 2).
  const lines = trendSeries(report.combined);
  const dropped = STUDENT_CHART_SERIES.filter((s) => !lines.includes(s));
  const trendLines: TrendLineSeries[] = lines.map((s, i) => ({ key: s.kind, label: t(`totals.${s.kind}`), color: s.color, line: s.line, marker: s.marker, area: i === 0 }));
  const trendGroups: TrendLineGroup[] = report.combined.map((c, i) => {
    const current = c.month === currentMonth;
    const values = lines.map((s) => s.value(c));
    const lead = lines.length > 0 ? lines[values.indexOf(Math.max(...values))] : null;
    const note = current ? t("charts.currentMonthOpen") : undefined;
    // Twelve labels with "T" and a year do not fit a phone: from nine months on the plain month number is printed (the
    // range in the subtitle and the full month in the accessible name carry the year).
    const many = report.combined.length > 8;
    const withYear = !many && (i === 0 || c.month.endsWith("-01"));
    return {
      key: c.month,
      shortLabel: t(many ? "charts.monthNumber" : withYear ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(c.month.slice(5)), year: c.month.slice(2, 4) }),
      current,
      note,
      href: lead && Math.max(...values) > 0 ? href(lead.listKind, { month: c.month }) : null,
      ariaLabel: `${monthText(c.month)}: ${lines.map((s) => t("charts.pointLabel", { series: t(`totals.${s.kind}`), count: s.value(c) })).join("; ")}${note ? `. ${note}` : ""}`,
      testId: `student-report-month-${c.month}`,
      points: lines.map((s) => ({ seriesKey: s.kind, value: s.value(c), valueText: number.format(s.value(c)), provisional: current })),
    };
  });

  // Breakdowns: shares are of the same period totals as the tiles.
  const reasonItems: BarListItem[] = reasonRanking(tot).map((row) => {
    const label = t(`reasons.${row.key}`);
    return {
      key: row.key,
      label,
      value: row.count,
      valueText: row.percent === null ? number.format(row.count) : t("charts.share", { count: row.count, percent: row.percent }),
      href: href("left", { reason: row.key }),
      ariaLabel: t("openList", { kind: `${t("kinds.left")} (${label})`, month: range, branch: scopeName(selectedBranchId), count: row.count }),
      testId: `student-report-bar-reason-${row.key}`,
    };
  });
  const courses = courseRanking(newByCourse, TOP_COURSES);
  const courseItem = (key: string, label: string, count: number, percent: number | null): BarListItem => ({
    key,
    label,
    value: count,
    valueText: percent === null ? number.format(count) : t("charts.share", { count, percent }),
    href: null,
    ariaLabel: t("charts.courseLabel", { course: label, count }),
    testId: `student-report-course-${key}`,
  });
  const courseItems: BarListItem[] = [
    ...courses.top.map((c) => courseItem(c.courseId, c.name, c.count, c.percent)),
    ...(courses.rest ? [courseItem("rest", t("charts.courseRest", { count: courses.rest.count }), courses.rest.students, courses.rest.percent)] : []),
  ];
  const branches = branchRanking(report);
  const compare = showBranch && selectedBranchId === null && branches.length > 1;
  const branchItems: BarListItem[] = compare
    ? branches.map((b) => ({
        key: b.branchId,
        label: b.branchName,
        value: b.newCount,
        valueText: b.percent === null ? t("charts.branchValue", { added: b.newCount, left: b.leftCount }) : t("charts.branchValueShare", { added: b.newCount, percent: b.percent, left: b.leftCount }),
        href: b.newCount > 0 ? href("new", { branchId: b.branchId }) : null,
        ariaLabel: t(b.newCount > 0 ? "charts.branchLabelOpen" : "charts.branchLabel", { branch: b.branchName, added: b.newCount, left: b.leftCount }),
        testId: `student-report-bar-branch-${b.branchId}`,
      }))
    : [];

  const tableLink = (
    <Link href={tableHref} className="inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">
      {t("charts.showTable")}
    </Link>
  );

  return (
    <>
      <KpiRow testId="student-report-totals">
        <KpiTile
          testId="student-report-kpi-studying"
          label={t("tiles.studying")}
          note={t("tiles.studyingNote")}
          value={number.format(studying.value)}
          valueFull={countText(studying.value)}
          delta={delta(studying.change, null)}
          spark={studying.spark}
          sparkLabel={sparkLabel(studying.spark)}
        />
        {flows.map(({ series: s, value, change, spark }) => (
          <KpiTile
            key={s.kind}
            testId={`student-report-kpi-${s.kind}`}
            label={t(`tiles.${s.kind as "new"}`)}
            value={number.format(value)}
            valueFull={countText(value)}
            delta={delta(change, s.moreIsBetter)}
            spark={spark}
            sparkLabel={sparkLabel(spark)}
            provisionalLabel={to === currentMonth ? r("provisional") : undefined}
            href={value > 0 ? href(s.listKind) : null}
          />
        ))}
        {showPaused ? (
          <KpiTile
            testId="student-report-kpi-paused"
            label={t("tiles.paused")}
            note={t("tiles.pausedNote")}
            value={number.format(paused.value)}
            valueFull={countText(paused.value)}
            delta={delta(paused.change, null)}
            spark={paused.spark}
            sparkLabel={sparkLabel(paused.spark)}
          />
        ) : null}
      </KpiRow>

      {hasData ? (
        <>
          <DashboardPanel
            testId="student-report-trend"
            title={t("charts.trendTitle")}
            subtitle={t("charts.trendSubtitle", { from: shortMonth(from), to: shortMonth(to) })}
            helpLabel={r("help")}
            help={
              <div className="flex flex-col gap-2">
                <p>{t("intro")}</p>
                <p>{t("charts.trendHint")}</p>
                <p>{t("charts.headcountHint")}</p>
                {dropped.length > 0 && lines.length > 0 ? <p>{dropped.map((s) => t("charts.droppedSeries", { series: t(`totals.${s.kind}`) })).join(" ")}</p> : null}
              </div>
            }
            actions={tableLink}
          >
            {lines.length > 0 ? (
              <TrendLine series={trendLines} groups={trendGroups} axisText={(v) => number.format(v)} caption={t("charts.trendCaption")} testId="student-report-chart-trend" />
            ) : (
              <p className="text-sm text-muted-foreground">{t("empty.description")}</p>
            )}
          </DashboardPanel>

          <PanelGrid>
            {reasonItems.length > 0 ? (
              <DashboardPanel testId="student-report-reasons" title={t("charts.reasonsTitle")} subtitle={t("charts.reasonsSubtitle", { from: shortMonth(from), to: shortMonth(to) })} helpLabel={r("help")} help={<p>{t("charts.reasonsHint")}</p>}>
                <BarList framed={false} items={reasonItems} caption={t("charts.reasonsCaption")} testId="student-report-chart-reasons" />
              </DashboardPanel>
            ) : null}
            {courseItems.length > 0 ? (
              <DashboardPanel testId="student-report-courses" title={t("charts.courseTitle")} subtitle={t("charts.courseSubtitle")} helpLabel={r("help")} help={<p>{t("charts.courseHint")}</p>}>
                <BarList framed={false} items={courseItems} caption={t("charts.courseCaption")} testId="student-report-chart-courses" />
              </DashboardPanel>
            ) : null}
            {compare ? (
              <DashboardPanel testId="student-report-branches" title={t("charts.branchTitle")} subtitle={t("charts.branchSubtitle")}>
                <BarList framed={false} items={branchItems} caption={t("charts.branchCaption")} testId="student-report-chart-branches" />
              </DashboardPanel>
            ) : null}
          </PanelGrid>
        </>
      ) : (
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      )}

      <details id="student-report-data" className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" open={tableOpen} data-testid="student-report-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{t("charts.showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
