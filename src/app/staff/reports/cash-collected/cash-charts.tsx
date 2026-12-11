import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { cashBranchGroups, cashCards, cashDrillHref, cashLegendHref, cashMethodSplit, cashMonthlyGroups } from "@/features/finance-reports/cash-chart";
import { monthsBetween } from "@/features/finance-reports/cash-params";
import type { CashReport, CashTotals } from "@/features/finance-reports/cash-service";
import { CASH_CHART_SERIES, CASH_SERIES, cashVisible, type CashSeries, type CashSeriesKey } from "@/features/finance-reports/cash-series";
import { changeText, compactVnd } from "@/features/finance-reports/pay-commission-chart";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Reports > Finance > Cash collected, chart-first (issue #322, docs/specs/reports.md): figure cards with
// the change against the previous period, one monthly chart (cash, refunds, net: one unit, never
// stacked), the split by method, with several branches a comparison, then the tables folded away as
// the text alternative. Server components, no client state. Money is compact on charts and cards,
// full in accessible names and the table. Transfers are carried tuition and never part of cash.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const LINK_CLASS = "rounded-md underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";

type View = { branchId: string | null; from: string; to: string; hide: CashSeriesKey[] };

export function CashCharts({ report, previous, showBranch, view, currentMonth, tables }: { report: CashReport; previous: CashTotals; showBranch: boolean; view: View; currentMonth: string; tables: React.ReactNode }) {
  const t = useTranslations("cashReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const text = (s: CashSeries, n: number) => (s.unit === "money" ? short(n) : number.format(n));
  const full = (s: CashSeries, n: number) => (s.unit === "money" ? formatVnd(n) : number.format(n));
  const cardLabel = (s: CashSeries) => t(`totals.${s.i18nKey}`);
  const months = monthsBetween(report.from, report.to);
  // The branches of the report, in the order of its rows (only the branches the user may read).
  const branches = [...new Map(report.rows.filter((r) => r.branchId !== null).map((r) => [r.branchId as string, { id: r.branchId as string, name: r.branchName }])).values()];
  const shown = cashVisible(CASH_CHART_SERIES, view.hide);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, label: cardLabel(s), shortLabel: t(`charts.series.${s.key}.short`), color: s.color, pattern: s.pattern }));
  const open = (m: string) => m === currentMonth;
  const cell = (s: CashSeries, value: number, scopeName: string, href: string | null, testId: string, provisional: boolean) => ({
    seriesKey: s.key,
    value,
    valueText: short(value),
    href,
    ariaLabel: provisional ? t("charts.cellLabelOpen", { series: cardLabel(s), scope: scopeName, amount: formatVnd(value), note: t("charts.currentMonthOpen") }) : t("charts.cellLabel", { series: cardLabel(s), scope: scopeName, amount: formatVnd(value) }),
    testId,
    provisional,
  });
  const monthGroups: ChartGroup[] = cashMonthlyGroups(months, report.rows, shown).map((g) => ({
    key: g.key,
    label: monthText(g.key),
    shortLabel: t(g.key === months[0] || g.key.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(g.key.slice(5)), year: g.key.slice(2, 4) }),
    note: open(g.key) ? t("charts.currentMonthOpen") : undefined,
    cells: shown.map((s) => cell(s, g.values[s.key], monthText(g.key), cashDrillHref(s.drill, g.values[s.key], view, g.key, view.branchId), `cash-bar-${s.key}-${g.key}`, open(g.key))),
  }));
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const compareSeries = shown.filter((s) => s.branchCompare);
  const compare = showBranch && branches.length > 1 && compareSeries.length > 0;
  const branchSeries = chartSeries.filter((s) => compareSeries.some((c) => c.key === s.key));
  const branchChart: ChartGroup[] = compare
    ? cashBranchGroups(branches, report.rows, compareSeries).map((g) => ({
        key: g.key,
        label: names.get(g.key) ?? "",
        cells: compareSeries.map((s) => cell(s, g.values[s.key], names.get(g.key) ?? "", cashDrillHref(s.drill, g.values[s.key], view, null, g.key), `cash-bar-branch-${s.key}-${g.key}`, false)),
      }))
    : [];
  const split = cashMethodSplit(report.total);
  const methodItems: BarListItem[] = split.map((m) => ({
    key: m.method,
    label: t(`methods.${m.method}`),
    value: m.amountVnd,
    valueText: t("charts.methodValue", { amount: short(m.amountVnd), percent: m.percent }),
    href: null,
    ariaLabel: t("charts.methodLabel", { method: t(`methods.${m.method}`), amount: formatVnd(m.amountVnd), percent: m.percent }),
    testId: `cash-method-${m.method}`,
  }));
  const cards = cashCards(CASH_SERIES, report.total, previous.total);
  const changeLine = (s: CashSeries, c: ReturnType<typeof changeText>) => {
    if (c.kind === "previousZero") return t("charts.previousZero");
    if (c.kind === "none") return t("charts.changeNone");
    const msg = (change: string) => t(c.kind === "up" ? "charts.changeUp" : "charts.changeDown", { change, percent: c.percent });
    return (
      <>
        <span aria-hidden="true">
          {c.kind === "up" ? "▲ " : "▼ "}
          {msg(text(s, c.change))}
        </span>
        <span className="sr-only">{msg(full(s, c.change))}</span>
      </>
    );
  };
  const previousRange = { from: previous.from, to: previous.to };

  return (
    <>
      <section aria-label={t("charts.kpiLabel")} className="flex flex-col gap-3" data-testid="cash-totals">
        <h2 className="text-lg font-semibold">{t("charts.kpiLabel")}</h2>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
          {cards.map(({ series: s, value, change }) => {
            const href = cashDrillHref(s.drill, value, view, null, view.branchId);
            const figure = (
              <>
                <span aria-hidden="true">{text(s, value)}</span>
                <span className="sr-only">{full(s, value)}</span>
              </>
            );
            return (
              <div key={s.key} className="min-w-0 rounded-lg border p-3" data-testid={`cash-kpi-${s.key}`}>
                <dt className="text-xs text-muted-foreground">{cardLabel(s)}</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums break-words lg:text-2xl" data-testid={`cash-kpi-value-${s.key}`} data-value={value}>
                  {href ? (
                    <Link href={href} className={cn("inline-flex min-h-touch items-center lg:min-h-8", LINK_CLASS)}>
                      {figure}
                    </Link>
                  ) : (
                    figure
                  )}
                </dd>
                <dd className="mt-1 text-xs text-muted-foreground" data-testid={`cash-kpi-change-${s.key}`}>
                  {changeLine(s, changeText(change))}
                </dd>
              </div>
            );
          })}
        </dl>
        <p className="text-xs text-muted-foreground">
          <span data-testid="cash-previous-period">{t("charts.previousPeriod", { from: shortMonth(previousRange.from), to: shortMonth(previousRange.to) })}</span>
          {view.to === currentMonth ? (
            <span className="block" data-testid="cash-current-month-note">
              {t("charts.currentMonthOpen")}
            </span>
          ) : null}
        </p>
      </section>

      <section aria-labelledby="cash-trend-title" className="flex flex-col gap-3" data-testid="cash-trend">
        <h2 id="cash-trend-title" className="text-lg font-semibold">
          {t("charts.monthlyCaption")}
        </h2>
        <ul aria-label={t("charts.legendLabel")} className="flex flex-wrap gap-2" data-testid="cash-legend">
          {CASH_CHART_SERIES.map((s) => {
            const isHidden = view.hide.includes(s.key);
            const href = cashLegendHref(view, s.key);
            const content = (
              <>
                <SeriesSwatch color={s.color} pattern={s.pattern} outline={isHidden} />
                <span className={cn("text-sm", isHidden && "text-muted-foreground line-through")}>{cardLabel(s)}</span>
              </>
            );
            const cls = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
            const common = { "data-testid": `cash-legend-${s.key}`, "data-state": isHidden ? "hidden" : "shown" } as const;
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
          {months.some(open) ? (
            <li>
              <span className="inline-flex min-h-touch items-center gap-2 rounded-md border border-dashed px-3 lg:min-h-8" data-testid="cash-legend-open">
                <ProvisionalSwatch />
                <span className="text-sm">{t("charts.currentMonthOpen")}</span>
              </span>
            </li>
          ) : null}
        </ul>
        <p className="text-xs text-muted-foreground">{t("charts.legendHint")}</p>
        <GroupedBars series={chartSeries} groups={monthGroups} layout="columns-from-lg" caption={t("charts.monthlyCaption")} testId="cash-chart" />
        <p className="text-xs text-muted-foreground" data-testid="cash-chart-hint">
          {t("charts.monthlyHint")}
        </p>
      </section>

      {report.total.collectedVnd > 0 ? (
        <section aria-labelledby="cash-method-title" className="flex flex-col gap-3" data-testid="cash-methods">
          <h2 id="cash-method-title" className="sr-only">
            {t("charts.methodCaption")}
          </h2>
          <BarList items={methodItems} caption={t("charts.methodCaption")} testId="cash-chart-methods" />
          <p className="text-xs text-muted-foreground">{t("charts.methodHint")}</p>
        </section>
      ) : null}

      {compare ? <GroupedBars series={branchSeries} groups={branchChart} layout="rows" caption={t("charts.branchesCaption")} testId="cash-chart-branches" /> : null}

      <details className="group" data-testid="cash-data">
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">{t("charts.showTable")}</summary>
        <div className="mt-4 flex flex-col gap-6">{tables}</div>
      </details>
    </>
  );
}
