import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import { GroupedBars, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { DeltaChip, deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { Sparkline } from "@/components/charts/sparkline";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { moneyBranchGroups, moneyCards, moneyDrillHref, moneyMonthlyGroups, MONEY_MORE_IS_BETTER, moneySpark, overdueBucketLink, type MoneyCard, type MoneyView } from "@/features/owner-overview/money-chart";
import type { MoneyFigures, OwnerMoneyOverview } from "@/features/owner-overview/money-model";
import { MONEY_COMPARE_SERIES, MONEY_SERIES, moneyChartSeries, moneyVisible, type MoneySeries } from "@/features/owner-overview/money-series";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Owner > Business performance > Money (issue #156) in the report dashboard pattern (docs/design/report-dashboards.md):
// five tiles (earned, collected, received in advance, outstanding, overdue) with the change against last month as the
// chip, the same month last year as a short note and a six-month sparkline; one trend panel of the two flows of similar
// size (earned and collected, 12 months); breakdown panels (overdue by age, refunds and discounts as rows with their own
// chip and sparkline, branch comparison when the request covers more than one branch); the numbers folded away as the
// text alternative. The chosen month is provisional everywhere but overdue: a word and a dashed outline, never colour
// alone. Synchronous server components, no client state, so a render test covers the empty case without a database.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TILE_KEYS = ["earned", "collected", "outstanding", "overdue", "receivedNotEarned"] as const;
const ROW_KEYS = ["refund", "discount"] as const;

type Props = {
  overview: OwnerMoneyOverview;
  view: MoneyView;
  /** Today in the tenant's zone, formatted (overdue is as of today). */
  today: string;
};

export function MoneyView({ overview, view, today }: Props) {
  const t = useTranslations("ownerOverview.money");
  const empty = overview.months.every((m) => Object.values(m.total).every((v) => v === 0)) && overview.overdue.total.total.amountVnd === 0;
  if (empty) {
    return (
      <>
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
        {overview.noPriceCount > 0 ? <p className="text-sm text-muted-foreground">{t("noPriceNote", { count: overview.noPriceCount })}</p> : null}
      </>
    );
  }
  return <MoneyCharts overview={overview} view={view} today={today} />;
}

function MoneyCharts({ overview, view, today }: Props) {
  const t = useTranslations("ownerOverview.money");
  const r = useTranslations("reportDashboard");
  const monthText = (m: string) => t("charts.monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const longLabel = (s: MoneySeries) => t(`figures.${s.i18nKey}`);
  const shortLabel = (s: MoneySeries) => t(`charts.series.${s.i18nKey as "earned"}`);
  const current = overview.currentMonth;
  const open = (m: string) => m === current;
  const scopeBranch = view.branchId;
  const byKey = new Map(moneyCards(overview, MONEY_SERIES, scopeBranch).map((c) => [c.series.key, c]));

  // The change chip: against last month (a rise is coloured by what it means for the figure).
  const chip = (c: PeriodChange, moreIsBetter: boolean | null): KpiDelta => {
    const x = changeText(c);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: t("kpi.srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: t("kpi.srFlat"), tone: "neutral" };
    const percent = number.format(x.percent);
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign: x.kind === "up" ? "+" : "−", percent }),
      srText: t(x.kind === "up" ? "kpi.srUp" : "kpi.srDown", { amount: formatVnd(x.change), percent }),
      tone: deltaTone(x.kind, moreIsBetter),
    };
  };
  // The same month last year: a short note beside the chip, the full sentence for screen readers.
  const yoy = (c: PeriodChange, key: string) => {
    const x = changeText(c);
    const percent = number.format(x.percent);
    const [text, sr] =
      x.kind === "previousZero"
        ? [t("kpi.yoyZero"), t("kpi.srYoyZero")]
        : x.kind === "none"
          ? [t("kpi.yoyFlat"), t("kpi.srYoyFlat")]
          : x.kind === "up"
            ? [t("kpi.yoyUp", { percent }), t("kpi.srYoyUp", { amount: formatVnd(x.change), percent })]
            : [t("kpi.yoyDown", { percent }), t("kpi.srYoyDown", { amount: formatVnd(x.change), percent })];
    return (
      <span data-testid={`money-kpi-${key}-yoy`}>
        <span aria-hidden>{text}</span>
        <span className="sr-only">{sr}</span>
      </span>
    );
  };
  const sparkOf = (c: MoneyCard) => moneySpark(overview, c.series, scopeBranch);
  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: short(v[0]), to: short(v[v.length - 1]) });

  const tile = (key: (typeof TILE_KEYS)[number]) => {
    const c = byKey.get(key)!;
    const spark = sparkOf(c);
    const lastMonth = c.changes.find((x) => x.label === "lastMonth");
    const lastYear = c.changes.find((x) => x.label === "lastYear");
    const node = (
      <KpiTile
        key={key}
        testId={`money-kpi-${key}`}
        label={t(`kpi.${key}`)}
        value={short(c.value)}
        valueFull={t("kpi.tileName", { long: longLabel(c.series), amount: formatVnd(c.value) })}
        delta={lastMonth ? chip(lastMonth.change, MONEY_MORE_IS_BETTER[key]) : undefined}
        note={lastYear ? yoy(lastYear.change, key) : undefined}
        spark={spark.length >= 2 ? spark : undefined}
        sparkLabel={spark.length >= 2 ? sparkLabel(spark) : undefined}
        provisionalLabel={c.provisional ? t("provisional") : undefined}
        href={moneyDrillHref(c.series.drill, c.value, overview.month, scopeBranch)}
      />
    );
    // Five tiles: the last one fills the phone row instead of leaving a hole.
    return key === "receivedNotEarned" ? (
      <div key={key} className="col-span-2 flex flex-col *:flex-1 lg:col-span-1">
        {node}
      </div>
    ) : (
      node
    );
  };

  // The trend: the two flows of similar size (hidden series from the URL stay hidden; the legend is not a toggle any more).
  const trendSeries = moneyVisible(moneyChartSeries("revenue"), view.hide);
  const lineSeries: TrendLineSeries[] = trendSeries.map((s, i) => ({ key: s.key, label: shortLabel(s), color: s.color, line: i === 0 ? "solid" : "dashed", marker: i === 0 ? "circle" : "square", area: i === 0 }));
  const trendGroups: TrendLineGroup[] = moneyMonthlyGroups(overview, trendSeries).map((g) => {
    const total = Math.max(0, ...trendSeries.map((s) => g.values[s.key]));
    const isOpen = open(g.key);
    const label = monthText(g.key);
    return {
      key: g.key,
      shortLabel: t("charts.monthTiny", { month: Number(g.key.slice(5)) }),
      current: isOpen,
      note: isOpen ? t("currentMonthOpen") : undefined,
      href: moneyDrillHref("earned", total, g.key, scopeBranch),
      ariaLabel: `${label}: ${trendSeries.map((s) => t("charts.pointLabel", { series: shortLabel(s), amount: formatVnd(g.values[s.key]) })).join("; ")}${isOpen ? `. ${t("currentMonthOpen")}` : ""}`,
      testId: `money-trend-${g.key}`,
      points: trendSeries.map((s) => ({ seriesKey: s.key, value: g.values[s.key], valueText: short(g.values[s.key]), provisional: isOpen })),
    };
  });

  // Overdue by age, as of today, with the share of the total.
  const overdueScope = scopeBranch === null ? overview.overdue.total : (overview.overdue.byBranch[scopeBranch] ?? overview.overdue.total);
  const overdueTotal = overdueScope.total.amountVnd;
  const overdueItems: BarListItem[] = overdueScope.buckets.map((b) => {
    const href = overdueBucketLink(b, scopeBranch);
    const percent = overdueTotal > 0 ? Math.round((b.amountVnd * 100) / overdueTotal) : 0;
    const args = { bucket: t(`buckets.${b.bucket as "0-7"}`), amount: formatVnd(b.amountVnd), percent, students: b.studentCount, enrolments: b.enrolmentCount };
    return {
      key: b.bucket,
      label: args.bucket,
      value: b.amountVnd,
      valueText: t("charts.overdueValue", { amount: short(b.amountVnd), percent }),
      href,
      ariaLabel: t(href ? "charts.overdueLabelOpen" : "charts.overdueLabel", args),
      testId: `money-overdue-${b.bucket}`,
    };
  });

  // Branch comparison for the chosen month: the two flows of similar size (refunds and discounts per branch are in the folded tables).
  const compare = overview.branches.length > 1;
  const names = new Map(overview.branches.map((b) => [b.id, b.name]));
  const compareSeries = MONEY_COMPARE_SERIES.filter((s) => s.chart === "revenue");
  const chartSeries: ChartSeries[] = compareSeries.map((s) => ({ key: s.key, label: longLabel(s), shortLabel: shortLabel(s), color: s.color, pattern: s.pattern }));
  const branchChart: ChartGroup[] = compare
    ? moneyBranchGroups(overview, compareSeries).map((g) => ({
        key: g.key,
        label: names.get(g.key) ?? "",
        cells: compareSeries.map((s) => {
          const value = g.values[s.key];
          const provisional = open(overview.month);
          const args = { series: longLabel(s), scope: names.get(g.key) ?? "", amount: formatVnd(value) };
          return {
            seriesKey: s.key,
            value,
            valueText: short(value),
            href: moneyDrillHref(s.drill, value, overview.month, g.key),
            ariaLabel: provisional ? t("charts.cellLabelOpen", { ...args, note: t("currentMonthOpen") }) : t("charts.cellLabel", args),
            testId: `money-bar-branch-${s.key}-${g.key}`,
            provisional,
          };
        }),
      }))
    : [];

  return (
    <>
      <KpiRow testId="money-cards">{TILE_KEYS.map(tile)}</KpiRow>
      {overview.noPriceCount > 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="money-no-price-note">
          {t("noPriceNote", { count: overview.noPriceCount })}
        </p>
      ) : null}

      <DashboardPanel testId="money-trend" title={t("panels.trend.title")} subtitle={t("panels.trend.subtitle")} helpLabel={r("help")} help={t("panels.trend.help")}>
        <TrendLine series={lineSeries} groups={trendGroups} axisText={short} caption={t("panels.trend.caption")} testId="money-chart-trend" />
      </DashboardPanel>

      <PanelGrid>
        <DashboardPanel testId="money-overdue" title={t("panels.overdue.title")} subtitle={t("panels.overdue.subtitle")} helpLabel={r("help")} help={t("panels.overdue.help")}>
          {overdueTotal > 0 ? (
            <BarList framed={false} items={overdueItems} caption={t("panels.overdue.caption", { date: today })} testId="money-chart-overdue" />
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="money-overdue-none">
              {t("charts.overdueNone")}
            </p>
          )}
        </DashboardPanel>

        <DashboardPanel testId="money-adjustments" title={t("panels.adjustments.title")} subtitle={t("panels.adjustments.subtitle", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })} helpLabel={r("help")} help={t("panels.adjustments.help")}>
          <ul className="flex flex-col divide-y">
            {ROW_KEYS.map((key) => {
              const c = byKey.get(key)!;
              const spark = sparkOf(c);
              const lastMonth = c.changes.find((x) => x.label === "lastMonth");
              const lastYear = c.changes.find((x) => x.label === "lastYear");
              return (
                <li key={key}>
                  <FigureRow
                    testId={`money-kpi-${key}`}
                    label={longLabel(c.series)}
                    provisionalLabel={c.provisional ? t("provisional") : undefined}
                    value={short(c.value)}
                    valueFull={formatVnd(c.value)}
                    delta={lastMonth ? chip(lastMonth.change, MONEY_MORE_IS_BETTER[key]) : undefined}
                    note={lastYear ? yoy(lastYear.change, key) : undefined}
                    spark={spark}
                    sparkLabel={sparkLabel(spark)}
                    href={moneyDrillHref(c.series.drill, c.value, overview.month, scopeBranch)}
                  />
                </li>
              );
            })}
          </ul>
        </DashboardPanel>

        {compare ? (
          <DashboardPanel className="lg:col-span-2" testId="money-branches" title={t("panels.branches.title")} subtitle={t("panels.branches.subtitle", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })}>
            <GroupedBars framed={false} series={chartSeries} groups={branchChart} layout="rows" caption={t("panels.branches.caption", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })} testId="money-chart-branches" />
          </DashboardPanel>
        ) : null}
      </PanelGrid>

      <details className="group rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="money-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">{r("showTable")}</summary>
        <div className="mt-3 flex flex-col gap-6">
          <MoneyTable id="all" scope={t("table.scopeAll")} overview={overview} pick={(m) => m.total} />
          {compare ? overview.branches.map((b) => <MoneyTable key={b.id} id={b.id} scope={b.name} overview={overview} pick={(m) => m.byBranch[b.id]} />) : null}
        </div>
      </details>
    </>
  );
}

/** A figure of a breakdown panel: label, value, change chip, the year note and a sparkline; one real link when a list exists behind it. */
function FigureRow({ testId, label, provisionalLabel, value, valueFull, delta, note, spark, sparkLabel, href }: { testId: string; label: string; provisionalLabel?: string; value: string; valueFull: string; delta?: KpiDelta; note?: ReactNode; spark: number[]; sparkLabel: string; href: string | null }) {
  const body = (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {label}
        {provisionalLabel ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground">{provisionalLabel}</span> : null}
      </span>
      <span className="text-right text-lg font-semibold tabular-nums" data-testid={`${testId}-value`}>
        <span aria-hidden>{value}</span>
        <span className="sr-only">{valueFull}</span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {delta ? <DeltaChip delta={delta} testId={`${testId}-delta`} /> : null}
        {note}
      </span>
      {spark.length >= 2 ? <Sparkline values={spark} ariaLabel={sparkLabel} className="h-[21px] w-[72px] justify-self-end sm:h-7 sm:w-24" testId={`${testId}-spark`} /> : <span />}
    </>
  );
  const base = "grid min-h-touch grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md px-1 py-2";
  return href ? (
    <Link href={href} className={cn(base, "hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")} data-testid={testId}>
      {body}
    </Link>
  ) : (
    <div className={base} data-testid={testId}>
      {body}
    </div>
  );
}

const TABLE_SERIES = MONEY_SERIES.filter((s) => s.value);

function MoneyTable({ id, scope, overview, pick }: { id: string; scope: string; overview: OwnerMoneyOverview; pick: (m: OwnerMoneyOverview["months"][number]) => MoneyFigures | undefined }) {
  const t = useTranslations("ownerOverview.money");
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`money-table-${id}`}>
      <h3 className="text-sm font-semibold">{t("table.caption", { scope })}</h3>
      <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={t("table.caption", { scope })}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.month")}</TableHead>
              {TABLE_SERIES.map((s) => (
                <TableHead key={s.key} className="text-right">
                  {t(`figures.${s.i18nKey}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...overview.months].reverse().map((m) => {
              const f = pick(m);
              const label = t("charts.monthLabel", { month: Number(m.month.slice(5)), year: m.month.slice(0, 4) });
              return (
                <TableRow key={m.month} data-testid={`money-row-${id}-${m.month}`} className={m.provisional ? "border-dashed" : undefined}>
                  <TableCell className="whitespace-nowrap">{m.provisional ? t("table.provisionalRow", { month: label, provisional: t("provisional") }) : label}</TableCell>
                  {TABLE_SERIES.map((s) => (
                    <TableCell key={s.key} className="text-right tabular-nums" data-testid={`money-cell-${id}-${s.key}-${m.month}`} data-value={f ? s.value!(f) : 0}>
                      {formatVnd(f ? s.value!(f) : 0)}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
