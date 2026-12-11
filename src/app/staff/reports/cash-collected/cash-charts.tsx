import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import { GroupedBars, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { cashBranchGroups, cashCards, cashCourseRanking, cashDrillHref, cashMethodSplit, cashMonthlyGroups, cashSpark, refundSharesTrend, sharePercent } from "@/features/finance-reports/cash-chart";
import { monthsBetween } from "@/features/finance-reports/cash-params";
import type { CashReport, CashTotals } from "@/features/finance-reports/cash-service";
import { CASH_CHART_SERIES, CASH_SERIES, type CashSeries } from "@/features/finance-reports/cash-series";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Reports > Finance > Cash collected as an analytics dashboard (issue #385, docs/design/report-dashboards.md): tiles with
// the change against the previous period and a sparkline over the selected months (cash, refunds, net, transfers, pauses),
// one trend panel of cash per month (refunds join it only when of similar size, else they stay a tile), breakdown panels
// (method, course, branch for readers of more than one branch), then the tables folded away as the text alternative.
// Server components, no client state. Money is compact on tiles and bars, full in accessible names and the tables.
// Transfers are carried tuition and never part of cash. Every figure comes from the same permitted rows as the tables.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TOP_COURSES = 5;

type View = { branchId: string | null; from: string; to: string };

export function CashCharts({ report, previous, showBranch, view, currentMonth, tables }: { report: CashReport; previous: CashTotals; showBranch: boolean; view: View; currentMonth: string; tables: React.ReactNode }) {
  const t = useTranslations("cashReport");
  const r = useTranslations("reportDashboard");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const text = (s: CashSeries, n: number) => (s.unit === "money" ? short(n) : number.format(n));
  const full = (s: CashSeries, n: number) => (s.unit === "money" ? formatVnd(n) : t("count", { count: n }));
  const tileLabel = (s: CashSeries) => t(`tiles.${s.key}`);
  const months = monthsBetween(report.from, report.to);
  const open = (m: string) => m === currentMonth;
  const provisional = months.some(open);
  const sparkLabel = (s: CashSeries, v: number[]) =>
    r("sparkSummary", {
      count: v.length,
      from: text(s, v[0]),
      to: text(s, v[v.length - 1]),
    });
  const delta = (s: CashSeries, c: PeriodChange): KpiDelta => {
    const x = changeText(c);
    if (x.kind === "previousZero")
      return {
        direction: "previousZero",
        text: r("previousZero"),
        srText: r("srPreviousZero"),
        tone: "neutral",
      };
    if (x.kind === "none")
      return {
        direction: "flat",
        text: r("deltaPercent", { sign: "", percent: 0 }),
        srText: r("srFlat"),
        tone: "neutral",
      };
    const percent = number.format(x.percent);
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign: x.kind === "up" ? "+" : "−", percent }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", {
        amount: full(s, x.change),
        percent,
      }),
      tone: deltaTone(x.kind, s.moreIsBetter),
    };
  };
  const cards = cashCards(CASH_SERIES, report.total, previous.total);
  const lastTile = cards.length - 1;

  // The trend: cash as one series of solid columns; refunds join it (second series, hatched) only when their largest month
  // is of similar size to cash's, otherwise they are a tile only (report-dashboards.md section 4).
  const monthly = cashMonthlyGroups(months, report.rows, CASH_CHART_SERIES);
  const withRefund = refundSharesTrend(
    monthly.map((g) => g.values.collected),
    monthly.map((g) => g.values.refund),
  );
  const trendSeries = CASH_CHART_SERIES.filter((s) => s.key === "collected" || withRefund);
  const chartSeries: ChartSeries[] = trendSeries.map((s) => ({
    key: s.key,
    label: tileLabel(s),
    shortLabel: t(`charts.series.${s.key as "collected"}.short`),
    color: s.color,
    pattern: s.pattern,
  }));
  const cell = (s: CashSeries, value: number, scopeName: string, href: string | null, testId: string, isOpen: boolean) => ({
    seriesKey: s.key,
    value,
    valueText: short(value),
    href,
    ariaLabel: isOpen
      ? t("charts.cellLabelOpen", {
          series: tileLabel(s),
          scope: scopeName,
          amount: formatVnd(value),
          note: t("charts.currentMonthOpen"),
        })
      : t("charts.cellLabel", {
          series: tileLabel(s),
          scope: scopeName,
          amount: formatVnd(value),
        }),
    testId,
    provisional: isOpen,
  });
  const monthGroups: ChartGroup[] = monthly.map((g) => ({
    key: g.key,
    label: monthText(g.key),
    shortLabel: t(g.key === months[0] || g.key.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(g.key.slice(5)), year: g.key.slice(2, 4) }),
    note: open(g.key) ? t("charts.currentMonthOpen") : undefined,
    cells: trendSeries.map((s) => cell(s, g.values[s.key], monthText(g.key), cashDrillHref(s.drill, g.values[s.key], view, g.key, view.branchId), `cash-bar-${s.key}-${g.key}`, open(g.key))),
  }));

  // Breakdowns, all as a share of cash collected in the range.
  const collected = report.total.collectedVnd;
  const shareItem = (key: string, name: string, amount: number, testId: string): BarListItem => {
    const percent = sharePercent(amount, collected) ?? 0;
    return {
      key,
      label: name,
      value: amount,
      valueText: t("charts.methodValue", { amount: short(amount), percent }),
      href: null,
      ariaLabel: t("charts.shareLabel", {
        name,
        amount: formatVnd(amount),
        percent,
      }),
      testId,
    };
  };
  const methodItems = cashMethodSplit(report.total).map((m) => shareItem(m.method, t(`methods.${m.method}`), m.amountVnd, `cash-method-${m.method}`));
  const ranking = cashCourseRanking(report.byCourse, TOP_COURSES);
  const courseItems: BarListItem[] = [...ranking.top.map((c) => shareItem(c.courseId, c.name, c.amountVnd, `cash-course-${c.courseId}`)), ...(ranking.rest ? [shareItem("rest", t("charts.courseRest", { count: ranking.rest.count }), ranking.rest.amountVnd, "cash-course-rest")] : [])];
  // The branches of the report, in the order of its rows (only the branches the user may read).
  const branches = [...new Map(report.rows.filter((row) => row.branchId !== null).map((row) => [row.branchId as string, row.branchName])).entries()];
  const collectedSeries = CASH_SERIES[0];
  const branchItems: BarListItem[] =
    showBranch && branches.length > 1
      ? cashBranchGroups(
          branches.map(([id]) => ({ id })),
          report.rows,
          [collectedSeries],
        )
          .map((g, i) => shareItem(g.key, branches[i][1], g.values.collected, `cash-bar-branch-collected-${g.key}`))
          .sort((a, b) => b.value - a.value)
      : [];
  const previousRange = { from: previous.from, to: previous.to };
  const tileNode = (c: (typeof cards)[number], i: number) => {
    const s = c.series;
    const spark = months.length > 1 ? cashSpark(months, report.rows, s) : [];
    const node = (
      <KpiTile
        key={s.key}
        testId={`cash-kpi-${s.key}`}
        label={tileLabel(s)}
        note={s.key === "transfers" ? t("tiles.transfersNote") : undefined}
        value={text(s, c.value)}
        valueFull={t("tiles.tileName", {
          label: tileLabel(s),
          amount: full(s, c.value),
        })}
        delta={delta(s, c.change)}
        spark={spark.length >= 2 ? spark : undefined}
        sparkLabel={spark.length >= 2 ? sparkLabel(s, spark) : undefined}
        provisionalLabel={provisional ? r("provisional") : undefined}
        href={cashDrillHref(s.drill, c.value, view, null, view.branchId)}
      />
    );
    // Five tiles: the last one fills the phone row instead of leaving a hole.
    return i === lastTile ? (
      <div key={s.key} className="col-span-2 flex flex-col *:flex-1 lg:col-span-1">
        {node}
      </div>
    ) : (
      node
    );
  };

  return (
    <>
      <KpiRow testId="cash-totals">{cards.map(tileNode)}</KpiRow>

      <DashboardPanel
        testId="cash-trend"
        title={t(withRefund ? "charts.trendTitleBoth" : "charts.trendTitle")}
        subtitle={t("period", {
          from: shortMonth(report.from),
          to: shortMonth(report.to),
        })}
        helpLabel={r("help")}
        help={
          <div className="flex flex-col gap-2">
            <p>{t("intro")}</p>
            <p>{t("charts.methodHint")}</p>
            <p data-testid="cash-previous-period">
              {t("charts.previousPeriod", {
                from: shortMonth(previousRange.from),
                to: shortMonth(previousRange.to),
              })}
            </p>
          </div>
        }
      >
        <GroupedBars series={chartSeries} groups={monthGroups} layout="columns-from-lg" caption={t(withRefund ? "charts.trendTitleBoth" : "charts.trendTitle")} testId="cash-chart" framed={false} />
      </DashboardPanel>

      {collected > 0 ? (
        <PanelGrid>
          <DashboardPanel testId="cash-methods" title={t("charts.methodTitle")} subtitle={t("charts.rankSubtitle")}>
            <BarList framed={false} items={methodItems} caption={t("charts.methodCaption")} testId="cash-chart-methods" />
          </DashboardPanel>
          {courseItems.length > 0 ? (
            <DashboardPanel testId="cash-courses" title={t("charts.courseTitle")} subtitle={t("charts.rankSubtitle")}>
              <BarList framed={false} items={courseItems} caption={t("charts.courseCaption")} testId="cash-chart-courses" />
            </DashboardPanel>
          ) : null}
          {branchItems.length > 0 ? (
            <DashboardPanel testId="cash-chart-branches" title={t("charts.branchTitle")} subtitle={t("charts.rankSubtitle")}>
              <BarList framed={false} items={branchItems} caption={t("charts.branchesCaption")} testId="cash-chart-branches-list" />
            </DashboardPanel>
          ) : null}
        </PanelGrid>
      ) : null}

      <details className={cn("group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5")} data-testid="cash-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{t("charts.showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
