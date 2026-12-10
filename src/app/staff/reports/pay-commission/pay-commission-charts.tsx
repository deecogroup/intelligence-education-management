import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { GroupedBars, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { branchGroups, changeText, compactVnd, monthlyGroups, periodChange } from "@/features/finance-reports/pay-commission-chart";
import type { CommissionCell, PayCell } from "@/features/finance-reports/pay-commission-model";
import { payCommissionQuery } from "@/features/finance-reports/pay-commission-params";
import type { PayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import { COMMISSION_SERIES, PAY_SERIES, toggleHidden, visibleOf, type FinanceSeries, type ReportSection, type SeriesKey } from "@/features/finance-reports/series";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { CommissionTable, PayTable } from "./pay-commission-tables";

// Reports > Finance > Pay and commission, chart-first (issues #170 and #328, docs/specs/reports.md): per
// section the figure cards (range totals with the change against the previous period of the same
// length), one monthly chart (a group per month, one bar per series of the registry, never stacked or
// added), with several branches a comparison chart, then the data tables folded away as the text
// alternative. Server components, no client state. Approved = solid; drafts and not-yet-filed amounts
// are grey with a pattern and always carry their word ("Tạm tính", "Bản nháp"). A section the caller
// may not read is never rendered (HR: no commission anywhere in the HTML).
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const LINK_CLASS = "rounded-md underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";

export type DrillHref = (kind: NonNullable<FinanceSeries<unknown>["drill"]>, month: string, branchId: string | null) => string | null;
type Scope = { branchId: string | null; from: string; to: string; hide: SeriesKey[] };
type Props = { report: PayCommissionReport; previous: PayCommissionReport; showBranch: boolean; scope: Scope; hrefOf: DrillHref; currentMonth: string };

function Block<C>({
  id,
  title,
  intro,
  series,
  section,
  total,
  previousTotal,
  months,
  branches,
  showBranch,
  scope,
  hrefOf,
  currentMonth,
  previousRange,
  warning,
  extraCards,
  tables,
}: {
  id: ReportSection;
  title: string;
  intro: string;
  series: readonly FinanceSeries<C>[];
  section: { rows: ({ branchId: string; month: string } & C)[]; byMonth: Record<string, C> };
  total: C;
  previousTotal: C;
  months: string[];
  branches: { id: string; name: string }[];
  showBranch: boolean;
  scope: Scope;
  hrefOf: DrillHref;
  currentMonth: string;
  previousRange: { from: string; to: string };
  warning?: ReactNode;
  extraCards?: ReactNode;
  tables: ReactNode;
}) {
  const t = useTranslations("payCommissionReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const label = (s: FinanceSeries<C>) => t(`charts.series.${s.i18nKey}.label`);
  const singleMonth = scope.from === scope.to;
  const shown = visibleOf(series, scope.hide);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, label: label(s), shortLabel: t(`charts.series.${s.i18nKey}.short`), color: s.color, pattern: s.pattern }));
  const cellOf = (s: FinanceSeries<C>, value: number, scopeName: string, month: string | null, branchId: string | null, testId: string) => ({
    seriesKey: s.key,
    value,
    valueText: short(value),
    href: s.drill && month ? hrefOf(s.drill, month, branchId) : null,
    ariaLabel: t("charts.cellLabel", { series: label(s), scope: scopeName, amount: formatVnd(value) }),
    testId,
  });
  const monthGroups: ChartGroup[] = monthlyGroups(months, section, shown).map((g) => ({
    key: g.key,
    label: monthText(g.key),
    shortLabel: t(g.key.endsWith("-01") || g.key === months[0] ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(g.key.slice(5)), year: g.key.slice(2, 4) }),
    cells: shown.map((s) => cellOf(s, g.values[s.key], monthText(g.key), g.key, scope.branchId, `pc-bar-${s.key}-${g.key}`)),
  }));
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const compare = showBranch && branches.length > 1;
  const branchChart: ChartGroup[] = compare
    ? branchGroups(branches, section, shown).map((g) => ({
        key: g.key,
        label: names.get(g.key) ?? "",
        cells: shown.map((s) => cellOf(s, g.values[s.key], names.get(g.key) ?? "", singleMonth ? scope.from : null, g.key, `pc-bar-branch-${s.key}-${g.key}`)),
      }))
    : [];
  const changeLine = (cur: number, prev: number) => {
    const c = changeText(periodChange(cur, prev));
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
  const cardHref = (s: FinanceSeries<C>) => (s.drill && singleMonth ? hrefOf(s.drill, scope.from, scope.branchId) : null);
  const legendHref = (key: SeriesKey) => {
    const next = toggleHidden(scope.hide, key, id);
    return next ? `/staff/reports/pay-commission${payCommissionQuery({ branchId: scope.branchId, from: scope.from, to: scope.to, hide: next })}` : null;
  };

  return (
    <section aria-labelledby={`pc-${id}-title`} className="flex flex-col gap-3" data-testid={`pc-section-${id}`}>
      <h2 id={`pc-${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="text-sm text-muted-foreground">{intro}</p>
      <dl aria-label={t("charts.kpiLabel", { section: title })} className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
        {series.map((s) => {
          const value = s.value(total);
          const href = value > 0 ? cardHref(s) : null;
          const figure = (
            <>
              <span aria-hidden="true">{short(value)}</span>
              <span className="sr-only">{formatVnd(value)}</span>
            </>
          );
          return (
            <div key={s.key} className="min-w-0 rounded-lg border p-3" data-testid={`pc-kpi-${s.key}`} data-series={s.key}>
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SeriesSwatch color={s.color} pattern={s.pattern} />
                {label(s)}
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums break-words lg:text-2xl" data-testid={`pc-kpi-value-${s.key}`} data-vnd={value}>
                {href ? (
                  <Link href={href} className={cn("inline-flex min-h-touch items-center lg:min-h-8", LINK_CLASS)}>
                    {figure}
                  </Link>
                ) : (
                  figure
                )}
              </dd>
              <dd className="mt-1 text-xs text-muted-foreground" data-testid={`pc-kpi-change-${s.key}`}>
                {changeLine(value, s.value(previousTotal))}
              </dd>
            </div>
          );
        })}
        {extraCards}
      </dl>
      <p className="text-xs text-muted-foreground">
        <span data-testid={`pc-previous-period-${id}`}>{t("charts.previousPeriod", { from: shortMonth(previousRange.from), to: shortMonth(previousRange.to) })}</span>
        {scope.to === currentMonth ? (
          <span className="block" data-testid={`pc-current-month-note-${id}`}>
            {t("charts.currentMonthOpen")}
          </span>
        ) : null}
      </p>
      {warning}
      <ul aria-label={t("charts.legendLabel")} className="flex flex-wrap gap-2" data-testid={`pc-legend-${id}`}>
        {series.map((s) => {
          const isHidden = scope.hide.includes(s.key);
          const href = legendHref(s.key);
          const content = (
            <>
              <SeriesSwatch color={s.color} pattern={s.pattern} outline={isHidden} />
              <span className={cn("text-sm", isHidden && "text-muted-foreground line-through")}>{label(s)}</span>
            </>
          );
          const cls = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
          const common = { "data-testid": `pc-legend-${s.key}`, "data-state": isHidden ? "hidden" : "shown" } as const;
          return (
            <li key={s.key}>
              {href ? (
                <Link href={href} aria-label={t(isHidden ? "charts.showSeries" : "charts.hideSeries", { series: label(s) })} className={cn(cls, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")} {...common}>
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
      </ul>
      <p className="text-xs text-muted-foreground">{t("charts.legendHint")}</p>
      <GroupedBars series={chartSeries} groups={monthGroups} layout="columns-from-lg" caption={t("charts.monthlyCaption", { section: title })} testId={`pc-chart-${id}`} />
      {compare ? <GroupedBars series={chartSeries} groups={branchChart} layout="rows" caption={t("charts.branchesCaption", { section: title })} testId={`pc-chart-${id}-branches`} /> : null}
      <details className="group" data-testid={`pc-data-${id}`}>
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">
          {t("charts.showTable")}
        </summary>
        <div className="mt-4">{tables}</div>
      </details>
    </section>
  );
}

export function PayCharts({ report, previous, showBranch, scope, hrefOf, currentMonth }: Props) {
  const t = useTranslations("payCommissionReport");
  const pay = report.pay;
  const unpriced = pay.total.unpricedLineCount;
  return (
    <Block<PayCell>
      id="pay"
      title={t("pay.title")}
      intro={t("pay.intro")}
      series={PAY_SERIES}
      section={pay}
      total={pay.total}
      previousTotal={previous.pay.total}
      months={report.months}
      branches={report.branches}
      showBranch={showBranch}
      scope={scope}
      hrefOf={hrefOf}
      currentMonth={currentMonth}
      previousRange={{ from: previous.from, to: previous.to }}
      extraCards={
        unpriced > 0 ? (
          <div className="min-w-0 rounded-lg border border-warning/40 bg-warning/10 p-3">
            <dt className="text-xs text-muted-foreground">{t("columns.unpricedLines")}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums break-words lg:text-2xl" data-testid="pc-kpi-pay-unpriced">
              {t("unpriced", { count: unpriced })}
            </dd>
          </div>
        ) : null
      }
      tables={<PayTable months={report.months} branches={report.branches} pay={pay} />}
    />
  );
}

export function CommissionCharts({ report, previous, showBranch, scope, hrefOf, currentMonth }: Props) {
  const t = useTranslations("payCommissionReport");
  const commission = report.commission;
  const before = previous.commission;
  if (commission === null || before === null) return null;
  return (
    <Block<CommissionCell>
      id="commission"
      title={t("commission.title")}
      intro={t("commission.intro")}
      series={COMMISSION_SERIES}
      section={commission}
      total={commission.total}
      previousTotal={before.total}
      months={report.months}
      branches={report.branches}
      showBranch={showBranch}
      scope={scope}
      hrefOf={hrefOf}
      currentMonth={currentMonth}
      previousRange={{ from: previous.from, to: previous.to }}
      tables={<CommissionTable months={report.months} branches={report.branches} commission={commission} />}
    />
  );
}
