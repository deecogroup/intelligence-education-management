import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import {
  earnedBranchGroups,
  earnedBranches,
  earnedBranchHref,
  earnedCards,
  earnedCourseRanking,
  earnedLegendHref,
  earnedMonthHref,
  earnedMonthlyGroups,
  earnedTableHref,
  overdueBucketHref,
  type EarnedView,
} from "@/features/finance-reports/earned-chart";
import { EARNED_CHART_SERIES, EARNED_SERIES, earnedVisible, type EarnedSeries } from "@/features/finance-reports/earned-series";
import { changeText, compactVnd } from "@/features/finance-reports/pay-commission-chart";
import type { EarnedOutstandingReport } from "@/features/finance-reports/service";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Reports > Finance > Earned and outstanding, chart-first (issue #323, docs/specs/reports.md): figure cards
// with the change against the previous month end, the trend of the last six month ends (earned in the month,
// received-not-earned, outstanding: one unit, never stacked, no cash series: earned revenue and cash are
// different measures), overdue by age as of today, the courses ranked, with several branches a comparison,
// then the table folded away as the text alternative. Server components, no client state. Money is compact on
// charts and cards, full in accessible names and the table.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const LINK_CLASS = "rounded-md underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";
const TOP_COURSES = 5;

type Props = {
  report: EarnedOutstandingReport;
  view: EarnedView;
  currentMonth: string;
  /** Today in the tenant's zone, formatted (the overdue chart is as of today). */
  today: string;
  /** More than one branch the user may read finance reports for. */
  showBranch: boolean;
  tableOpen: boolean;
  tables: React.ReactNode;
};

export function EarnedCharts({ report, view, currentMonth, today, showBranch, tableOpen, tables }: Props) {
  const t = useTranslations("earnedOutstanding");
  const monthText = (m: string) => t("filters.monthOption", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const cardLabel = (s: EarnedSeries) => t(`totals.${s.i18nKey}`);
  const bucketLabel = (b: string) => t(`overdue.buckets.${b as "0-7"}`);
  const shown = earnedVisible(EARNED_CHART_SERIES, view.hide);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, label: cardLabel(s), shortLabel: t(`charts.series.${s.key as "earnedInPeriod"}`), color: s.color, pattern: s.pattern }));
  const open = (m: string) => m === currentMonth;
  const cell = (s: EarnedSeries, value: number, scopeName: string, href: string | null, testId: string, provisional: boolean) => ({
    seriesKey: s.key,
    value,
    valueText: short(value),
    href,
    ariaLabel: provisional ? t("charts.cellLabelOpen", { series: cardLabel(s), scope: scopeName, amount: formatVnd(value), note: t("charts.currentMonthOpen") }) : t("charts.cellLabel", { series: cardLabel(s), scope: scopeName, amount: formatVnd(value) }),
    testId,
    provisional,
  });
  const trendGroups: ChartGroup[] = earnedMonthlyGroups(report.trend, shown).map((g, i) => ({
    key: g.key,
    label: monthText(g.key),
    shortLabel: t(i === 0 || g.key.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(g.key.slice(5)), year: g.key.slice(2, 4) }),
    note: open(g.key) ? t("charts.currentMonthOpen") : undefined,
    cells: shown.map((s) => cell(s, g.values[s.key], monthText(g.key), earnedMonthHref(g.key, g.values[s.key], view), `earned-bar-${s.key}-${g.key}`, open(g.key))),
  }));

  const branches = earnedBranches(report.rows);
  const compareSeries = shown.filter((s) => s.branchCompare);
  const compare = showBranch && branches.length > 1 && compareSeries.length > 0;
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const branchChart: ChartGroup[] = compare
    ? earnedBranchGroups(branches, report.rows, compareSeries).map((g) => ({
        key: g.key,
        label: names.get(g.key) ?? "",
        cells: compareSeries.map((s) => cell(s, g.values[s.key], names.get(g.key) ?? "", earnedBranchHref(g.key, g.values[s.key], view), `earned-bar-branch-${s.key}-${g.key}`, false)),
      }))
    : [];

  const ranking = earnedCourseRanking(report.rows, TOP_COURSES);
  const tableHref = earnedTableHref(view);
  const courseItem = (key: string, label: string, earned: number, outstanding: number, href: string | null): BarListItem => ({
    key,
    label,
    value: earned,
    valueText: t("charts.courseValue", { earned: short(earned), outstanding: short(outstanding) }),
    href,
    ariaLabel: t(href && earned > 0 ? "charts.courseLabelOpen" : "charts.courseLabel", { course: label, earned: formatVnd(earned), outstanding: formatVnd(outstanding) }),
    testId: `earned-course-${key}`,
  });
  const courseItems: BarListItem[] = [
    ...ranking.top.map((c) => courseItem(c.courseId, c.name, c.earnedInPeriodVnd, c.outstandingVnd, null)),
    ...(ranking.rest ? [courseItem("rest", t("charts.courseRest", { count: ranking.rest.count }), ranking.rest.earnedInPeriodVnd, ranking.rest.outstandingVnd, tableHref)] : []),
  ];

  const overdueItems: BarListItem[] = report.overdue.buckets.map((b) => {
    const href = overdueBucketHref(b, view.branchId);
    const args = { bucket: bucketLabel(b.bucket), amount: formatVnd(b.amountVnd), students: b.studentCount, enrolments: b.enrolmentCount };
    return {
      key: b.bucket,
      label: bucketLabel(b.bucket),
      value: b.amountVnd,
      valueText: t("charts.overdueValue", { amount: short(b.amountVnd), students: b.studentCount }),
      href,
      ariaLabel: t(href ? "charts.overdueLabelOpen" : "charts.overdueLabel", args),
      testId: `earned-overdue-${b.bucket}`,
    };
  });

  const cards = earnedCards(EARNED_SERIES, report.total, report.trend[report.trend.length - 2]?.total ?? report.total);
  const hasPrevious = report.trend.length > 1;
  const previousMonth = report.trend[report.trend.length - 2]?.month;
  const changeLine = (c: ReturnType<typeof changeText>) => {
    if (c.kind === "previousZero") return t("charts.previousZero");
    if (c.kind === "none") return t("charts.changeNone");
    const msg = (change: string) => t(c.kind === "up" ? "charts.changeUp" : "charts.changeDown", { change, percent: c.percent });
    return (
      <>
        <span aria-hidden="true">
          {c.kind === "up" ? "▲ " : "▼ "}
          {msg(short(c.change))}
        </span>
        <span className="sr-only">{msg(formatVnd(c.change))}</span>
      </>
    );
  };

  return (
    <>
      <section aria-label={t("charts.kpiLabel")} className="flex flex-col gap-3" data-testid="earned-totals">
        <h2 className="text-lg font-semibold">{t("charts.kpiLabel")}</h2>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          {cards.map(({ series: s, value, change }) => {
            const figure = (
              <>
                <span aria-hidden="true">{short(value)}</span>
                <span className="sr-only">{formatVnd(value)}</span>
              </>
            );
            return (
              <div key={s.key} className="min-w-0 rounded-lg border p-3" data-testid={`earned-kpi-${s.key}`}>
                <dt className="text-xs text-muted-foreground">{cardLabel(s)}</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums break-words" data-testid={`earned-total-${s.key}`} data-value={value}>
                  {value > 0 ? (
                    <Link href={tableHref} className={cn("inline-flex min-h-touch items-center lg:min-h-8", LINK_CLASS)}>
                      {figure}
                    </Link>
                  ) : (
                    figure
                  )}
                </dd>
                {hasPrevious ? (
                  <dd className="mt-1 text-xs text-muted-foreground" data-testid={`earned-kpi-change-${s.key}`}>
                    {changeLine(changeText(change))}
                  </dd>
                ) : null}
              </div>
            );
          })}
        </dl>
        <p className="text-xs text-muted-foreground">
          {previousMonth ? <span data-testid="earned-previous-period">{t("charts.previousPeriod", { month: Number(previousMonth.slice(5)), year: previousMonth.slice(0, 4) })}</span> : null}
          {view.month === currentMonth ? (
            <span className="block" data-testid="earned-current-month-note">
              {t("charts.currentMonthOpen")}
            </span>
          ) : null}
        </p>
        {report.total.noPriceCount > 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="earned-no-price-note">
            {t("noPriceNote", { count: report.total.noPriceCount })}
          </p>
        ) : null}
      </section>

      <section id="earned-trend" aria-labelledby="earned-trend-title" className="flex scroll-mt-4 flex-col gap-3" data-testid="earned-trend">
        <h2 id="earned-trend-title" className="text-lg font-semibold">
          {t("charts.trendTitle")}
        </h2>
        <ul aria-label={t("charts.legendLabel")} className="flex flex-wrap gap-2" data-testid="earned-legend">
          {EARNED_CHART_SERIES.map((s) => {
            const isHidden = view.hide.includes(s.key);
            const href = earnedLegendHref(view, s.key);
            const content = (
              <>
                <SeriesSwatch color={s.color} pattern={s.pattern} outline={isHidden} />
                <span className={cn("text-sm", isHidden && "text-muted-foreground line-through")}>{cardLabel(s)}</span>
              </>
            );
            const cls = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
            const common = { "data-testid": `earned-legend-${s.key}`, "data-state": isHidden ? "hidden" : "shown" } as const;
            return (
              <li key={s.key}>
                {href ? (
                  <Link href={href} aria-label={t(isHidden ? "charts.showSeries" : "charts.hideSeries", { series: cardLabel(s) })} className={cn(cls, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")} {...common}>
                    {content}
                  </Link>
                ) : (
                  <span className={cls} {...common}>
                    {content}
                  </span>
                )}
              </li>
            );
          })}
          {report.trend.some((p) => open(p.month)) ? (
            <li>
              <span className="inline-flex min-h-touch items-center gap-2 rounded-md border border-dashed px-3 lg:min-h-8" data-testid="earned-legend-open">
                <ProvisionalSwatch />
                <span className="text-sm">{t("charts.currentMonthOpen")}</span>
              </span>
            </li>
          ) : null}
        </ul>
        <p className="text-xs text-muted-foreground">{t("charts.legendHint")}</p>
        <GroupedBars series={chartSeries} groups={trendGroups} layout="columns-from-lg" caption={t("charts.trendCaption")} testId="earned-chart" />
        <p className="text-xs text-muted-foreground" data-testid="earned-chart-hint">
          {t("charts.trendHint")}
        </p>
      </section>

      <section aria-labelledby="earned-overdue-title" className="flex flex-col gap-3" data-testid="earned-overdue">
        <h2 id="earned-overdue-title" className="text-lg font-semibold">
          {t("overdue.title")}
        </h2>
        <BarList items={overdueItems} caption={t("charts.overdueCaption", { date: today })} testId="earned-chart-overdue" />
        <p className="text-xs text-muted-foreground" data-testid="earned-overdue-hint">
          {t("charts.overdueHint")}
        </p>
        <p className="text-sm font-medium tabular-nums" data-testid="earned-overdue-total">
          {report.overdue.total.enrolmentCount === 0 ? t("overdue.none") : t("overdue.totalLine", { amount: formatVnd(report.overdue.total.amountVnd), students: report.overdue.total.studentCount })}
        </p>
      </section>

      {courseItems.length > 0 ? (
        <section aria-labelledby="earned-courses-title" className="flex flex-col gap-3" data-testid="earned-courses">
          <h2 id="earned-courses-title" className="sr-only">
            {t("charts.courseCaption")}
          </h2>
          <BarList items={courseItems} caption={t("charts.courseCaption")} testId="earned-chart-courses" />
          <p className="text-xs text-muted-foreground">{t("charts.courseHint")}</p>
        </section>
      ) : null}

      {compare ? <GroupedBars series={chartSeries.filter((s) => compareSeries.some((c) => c.key === s.key))} groups={branchChart} layout="rows" caption={t("charts.branchesCaption", { month: monthText(view.month) })} testId="earned-chart-branches" /> : null}

      <details id="earned-data" className="group scroll-mt-4" open={tableOpen} data-testid="earned-data">
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">{t("charts.showTable")}</summary>
        <div className="mt-4 flex flex-col gap-6">{tables}</div>
      </details>
    </>
  );
}
