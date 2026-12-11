import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, compactVnd } from "@/components/charts/figures";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import {
  earnedBranchHref,
  earnedBranchRanking,
  earnedCourseRanking,
  earnedMonthHref,
  earnedMonthlyGroups,
  earnedTableHref,
  earnedTiles,
  overdueBucketHref,
  sharePercent,
  type EarnedView,
} from "@/features/finance-reports/earned-chart";
import { EARNED_CHART_SERIES, EARNED_TILE_SERIES, type EarnedSeries } from "@/features/finance-reports/earned-series";
import type { EarnedOutstandingReport } from "@/features/finance-reports/service";
import { formatVnd } from "@/lib/format/money";

// Reports > Finance > Earned and outstanding as an analytics dashboard (issue #386, docs/design/report-dashboards.md):
// tiles with a change chip and a sparkline over the six month ends (earned in the month, received-not-earned,
// outstanding, overdue), a trend line of the two flows of similar size (outstanding is a balance, so a tile),
// breakdown panels (overdue by age as of today, courses, branches), then the table folded away as the text
// alternative. Server components, no client state. Money is compact on tiles and axes, full in accessible names and
// the table. Every figure comes from the same permitted report rows as the table.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TOP_COURSES = 5;
const SECTION_LINK = "inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8";

type Props = {
  report: EarnedOutstandingReport;
  view: EarnedView;
  currentMonth: string;
  /** Today in the tenant's zone, formatted (the overdue panel is as of today). */
  today: string;
  /** More than one branch the user may read finance reports for. */
  showBranch: boolean;
  tableOpen: boolean;
  tables: React.ReactNode;
  /** The overdue list, already filtered to the same branch (`/staff/tuition/overdue` plus its query). */
  overdueHref: string;
};

export function EarnedCharts({ report, view, currentMonth, today, showBranch, tableOpen, tables, overdueHref }: Props) {
  const t = useTranslations("earnedOutstanding");
  const r = useTranslations("reportDashboard");
  const monthText = (m: string) => t("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const open = (m: string) => m === currentMonth;
  const tableHref = earnedTableHref(view);
  const tiles = earnedTiles(EARNED_TILE_SERIES, report.trend);
  const label = (s: EarnedSeries) => t(`totals.${s.i18nKey}`);
  const tileLabel = (s: EarnedSeries) => t(`tiles.${s.key as "earnedInPeriod"}`);
  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: short(v[0]), to: short(v[v.length - 1]) });
  const delta = (c: NonNullable<(typeof tiles)[number]["change"]>, moreIsBetter: boolean | null): KpiDelta => {
    const x = changeText(c);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const sign = x.kind === "up" ? "+" : "−";
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign, percent: number.format(x.percent) }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", { amount: formatVnd(x.change), percent: number.format(x.percent) }),
      tone: deltaTone(x.kind, moreIsBetter),
    };
  };

  // Trend: the two flows of similar size over the six month ends; the unfinished current month is marked.
  const trendSeries: TrendLineSeries[] = EARNED_CHART_SERIES.map((s, i) => ({ key: s.key, label: label(s), color: s.color, line: s.line, marker: s.marker, area: i === 0 }));
  const trendGroups: TrendLineGroup[] = earnedMonthlyGroups(report.trend, EARNED_CHART_SERIES).map((g, i) => {
    const current = open(g.key);
    const values = EARNED_CHART_SERIES.map((s) => g.values[s.key]);
    const note = current ? t("charts.currentMonthOpen") : undefined;
    return {
      key: g.key,
      shortLabel: t(i === 0 || g.key.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(g.key.slice(5)), year: g.key.slice(2, 4) }),
      current,
      note,
      href: earnedMonthHref(g.key, Math.max(...values), view),
      ariaLabel: `${monthText(g.key)}: ${EARNED_CHART_SERIES.map((s, k) => t("charts.pointLabel", { series: label(s), amount: formatVnd(values[k]) })).join("; ")}${note ? `. ${note}` : ""}`,
      testId: `earned-month-${g.key}`,
      points: EARNED_CHART_SERIES.map((s, k) => ({ seriesKey: s.key, value: values[k], valueText: short(values[k]), provisional: current })),
    };
  });
  const previousMonth = report.trend.length > 1 ? report.trend[report.trend.length - 2].month : null;

  // Breakdowns: courses and branches ranked by earned revenue in the month, with the share of the priced total.
  const ranking = earnedCourseRanking(report.rows, TOP_COURSES);
  const branchRanking = earnedBranchRanking(report.rows);
  const earnedTotal = branchRanking.reduce((n, b) => n + b.earnedInPeriodVnd, 0);
  const rowItem = (key: string, name: string, earned: number, outstanding: number, href: string | null, testId: string): BarListItem => {
    const percent = sharePercent(earned, earnedTotal);
    return {
      key,
      label: name,
      value: earned,
      valueText: percent === null ? short(earned) : t("charts.valueWithShare", { amount: short(earned), percent }),
      href,
      ariaLabel: t(href && earned > 0 ? "charts.courseLabelOpen" : "charts.courseLabel", { course: name, earned: formatVnd(earned), outstanding: formatVnd(outstanding) }),
      testId,
    };
  };
  const courseItems: BarListItem[] = [
    ...ranking.top.map((c) => rowItem(c.courseId, c.name, c.earnedInPeriodVnd, c.outstandingVnd, null, `earned-course-${c.courseId}`)),
    ...(ranking.rest ? [rowItem("rest", t("charts.courseRest", { count: ranking.rest.count }), ranking.rest.earnedInPeriodVnd, ranking.rest.outstandingVnd, tableHref, "earned-course-rest")] : []),
  ];
  const compare = showBranch && branchRanking.length > 1;
  const branchItems: BarListItem[] = compare
    ? branchRanking.map((b) => rowItem(b.branchId, b.name, b.earnedInPeriodVnd, b.outstandingVnd, earnedBranchHref(b.branchId, b.earnedInPeriodVnd, view), `earned-bar-branch-${b.branchId}`))
    : [];

  const overdueTotal = report.overdue.total.amountVnd;
  const overdueItems: BarListItem[] = report.overdue.buckets.map((b) => {
    const href = overdueBucketHref(b, view.branchId);
    const bucket = t(`overdue.buckets.${b.bucket as "0-7"}`);
    const percent = sharePercent(b.amountVnd, overdueTotal);
    const args = { bucket, amount: formatVnd(b.amountVnd), students: b.studentCount, enrolments: b.enrolmentCount };
    return {
      key: b.bucket,
      label: bucket,
      value: b.amountVnd,
      valueText: percent === null ? t("charts.overdueValue", { amount: short(b.amountVnd), students: b.studentCount }) : t("charts.overdueValueShare", { amount: short(b.amountVnd), percent, students: b.studentCount }),
      href,
      ariaLabel: t(href ? "charts.overdueLabelOpen" : "charts.overdueLabel", args),
      testId: `earned-overdue-${b.bucket}`,
    };
  });

  return (
    <>
      <KpiRow testId="earned-totals">
        {tiles.map(({ series: s, value, change, spark }) => (
          <KpiTile
            key={s.key}
            testId={`earned-kpi-${s.key}`}
            label={tileLabel(s)}
            note={s.key === "earnedInPeriod" ? t("tiles.earnedInPeriodNote") : undefined}
            value={short(value)}
            valueFull={formatVnd(value)}
            delta={change ? delta(change, s.moreIsBetter) : undefined}
            spark={spark}
            sparkLabel={sparkLabel(spark)}
            provisionalLabel={view.month === currentMonth ? r("provisional") : undefined}
            href={value > 0 ? tableHref : null}
          />
        ))}
        <KpiTile
          testId="earned-kpi-overdue"
          label={t("tiles.overdue")}
          note={t("tiles.overdueNote")}
          value={short(overdueTotal)}
          valueFull={formatVnd(overdueTotal)}
          href={report.overdue.total.enrolmentCount > 0 ? overdueHref : null}
        />
      </KpiRow>
      {report.total.noPriceCount > 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="earned-no-price-note">
          {t("noPriceNote", { count: report.total.noPriceCount })}
        </p>
      ) : null}

      <div id="earned-trend" className="scroll-mt-4">
        <DashboardPanel
          testId="earned-trend"
          title={t("charts.trendTitle")}
          subtitle={t("charts.trendSubtitle", { month: monthText(view.month) })}
          helpLabel={r("help")}
          help={
            <div className="flex flex-col gap-2">
              <p>{t("intro")}</p>
              <p>{t("charts.trendHint")}</p>
              {previousMonth ? <p data-testid="earned-previous-period">{t("charts.previousPeriod", { month: Number(previousMonth.slice(5)), year: previousMonth.slice(0, 4) })}</p> : null}
            </div>
          }
          actions={
            <Link href={tableHref} className={SECTION_LINK}>
              {t("charts.showTable")}
            </Link>
          }
        >
          <TrendLine series={trendSeries} groups={trendGroups} axisText={short} caption={t("charts.trendCaption")} testId="earned-chart" />
        </DashboardPanel>
      </div>

      <PanelGrid>
        <DashboardPanel testId="earned-overdue" title={t("overdue.title")} subtitle={t("charts.overdueSubtitle", { date: today })} helpLabel={r("help")} help={<p>{t("overdue.intro")}</p>}>
          <BarList framed={false} items={overdueItems} caption={t("charts.overdueCaption", { date: today })} testId="earned-chart-overdue" />
        </DashboardPanel>
        {courseItems.length > 0 ? (
          <DashboardPanel testId="earned-courses" title={t("charts.courseTitle")} subtitle={t("charts.rankSubtitle", { month: monthText(view.month) })} helpLabel={r("help")} help={<p>{t("charts.courseHint")}</p>}>
            <BarList framed={false} items={courseItems} caption={t("charts.courseCaption")} testId="earned-chart-courses" />
          </DashboardPanel>
        ) : null}
        {compare ? (
          <DashboardPanel testId="earned-chart-branches" title={t("charts.branchTitle")} subtitle={t("charts.rankSubtitle", { month: monthText(view.month) })}>
            <BarList framed={false} items={branchItems} caption={t("charts.branchesCaption", { month: monthText(view.month) })} testId="earned-chart-branches-list" />
          </DashboardPanel>
        ) : null}
      </PanelGrid>

      <details id="earned-data" className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" open={tableOpen} data-testid="earned-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{t("charts.showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
