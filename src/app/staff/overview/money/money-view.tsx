import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { FigureCard } from "@/components/charts/figure-card";
import { changeText, compactVnd } from "@/components/charts/figures";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { moneyBranchGroups, moneyCards, moneyDrillHref, moneyLegendHref, moneyMonthlyGroups, overdueBucketLink, type MoneyChange, type MoneyView } from "@/features/owner-overview/money-chart";
import type { MoneyFigures, OwnerMoneyOverview } from "@/features/owner-overview/money-model";
import { MONEY_CHART_IDS, MONEY_COMPARE_SERIES, MONEY_SERIES, moneyChartSeries, moneyVisible, type MoneyChartId, type MoneySeries } from "@/features/owner-overview/money-series";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Owner > Business performance > Money (issue #156, docs/specs/reports.md): chart-first. Figure cards (seven,
// overdue last) with the change against last month and the same month last year, three trend charts of the
// last 12 months (one unit each, never stacked), overdue by age as of today, a branch comparison when the
// request covers more than one branch, then the numbers folded away as the text alternative. The current month
// is provisional everywhere but overdue: a word and a dashed outline, never colour alone. Synchronous server
// components, no client state, so a render test covers the empty case without a database.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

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
  const monthText = (m: string) => t("charts.monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const cardLabel = (s: MoneySeries) => t(`figures.${s.i18nKey}`);
  const shortLabel = (s: MoneySeries) => t(`charts.series.${s.i18nKey as "earned"}`);
  const chartSeriesOf = (series: readonly MoneySeries[]): ChartSeries[] => series.map((s) => ({ key: s.key, label: cardLabel(s), shortLabel: shortLabel(s), color: s.color, pattern: s.pattern }));
  const current = overview.currentMonth;
  const open = (m: string) => m === current;
  const provisionalMonth = overview.months.find((m) => m.provisional)?.month;
  const bucketLabel = (b: string) => t(`buckets.${b as "0-7"}`);
  const scopeBranch = view.branchId;

  const cell = (s: MoneySeries, value: number, scopeName: string, href: string | null, testId: string, provisional: boolean) => ({
    seriesKey: s.key,
    value,
    valueText: short(value),
    href,
    ariaLabel: provisional ? t("charts.cellLabelOpen", { series: cardLabel(s), scope: scopeName, amount: formatVnd(value), note: t("currentMonthOpen") }) : t("charts.cellLabel", { series: cardLabel(s), scope: scopeName, amount: formatVnd(value) }),
    testId,
    provisional,
  });

  // The cards.
  const cards = moneyCards(overview, MONEY_SERIES, scopeBranch);
  const changeLine = (s: MoneySeries, c: MoneyChange) => {
    const period = t(`cards.${c.label}`);
    const text = changeText(c.change);
    if (text.kind === "previousZero") return t("cards.previousZero", { period });
    if (text.kind === "none") return t("cards.changeNone", { period });
    const msg = (change: string) => t(text.kind === "up" ? "cards.changeUp" : "cards.changeDown", { period, change, percent: text.percent });
    return (
      <>
        <span aria-hidden="true">
          {text.kind === "up" ? "▲ " : "▼ "}
          {msg(short(text.change))}
        </span>
        <span className="sr-only">{msg(formatVnd(text.change))}</span>
      </>
    );
  };

  // A trend chart per registry group.
  const trend = (id: MoneyChartId) => {
    const all = moneyChartSeries(id);
    const shown = moneyVisible(all, view.hide);
    const groups: ChartGroup[] = moneyMonthlyGroups(overview, shown).map((g, i) => ({
      key: g.key,
      label: monthText(g.key),
      shortLabel: t(i === 0 || g.key.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(g.key.slice(5)), year: g.key.slice(2, 4) }),
      note: open(g.key) ? t("currentMonthOpen") : undefined,
      cells: shown.map((s) => cell(s, g.values[s.key], monthText(g.key), moneyDrillHref(s.drill, g.values[s.key], g.key, scopeBranch), `money-bar-${s.key}-${g.key}`, open(g.key))),
    }));
    return (
      <section key={id} aria-labelledby={`money-${id}-title`} className="flex flex-col gap-3" data-testid={`money-trend-${id}`}>
        <h2 id={`money-${id}-title`} className="text-lg font-semibold">
          {t(`charts.${id}.title`)}
        </h2>
        <ul aria-label={t("charts.legendLabel")} className="flex flex-wrap gap-2" data-testid={`money-legend-${id}`}>
          {all.map((s) => {
            const isHidden = view.hide.includes(s.key);
            const href = moneyLegendHref(view, s.key);
            const content = (
              <>
                <SeriesSwatch color={s.color} pattern={s.pattern} outline={isHidden} />
                <span className={cn("text-sm", isHidden && "text-muted-foreground line-through")}>{cardLabel(s)}</span>
              </>
            );
            const cls = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
            const common = { "data-testid": `money-legend-${s.key}`, "data-state": isHidden ? "hidden" : "shown" } as const;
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
          {provisionalMonth ? (
            <li>
              <span className="inline-flex min-h-touch items-center gap-2 rounded-md border border-dashed px-3 lg:min-h-8" data-testid={`money-legend-open-${id}`}>
                <ProvisionalSwatch />
                <span className="text-sm">{t("currentMonthOpen")}</span>
              </span>
            </li>
          ) : null}
        </ul>
        <GroupedBars series={chartSeriesOf(shown)} groups={groups} layout="columns-from-lg" caption={t(`charts.${id}.caption`)} testId={`money-chart-${id}`} />
        <p className="text-xs text-muted-foreground">{t(`charts.${id}.hint`)}</p>
      </section>
    );
  };

  // Overdue by age, as of today.
  const overdueScope = scopeBranch === null ? overview.overdue.total : (overview.overdue.byBranch[scopeBranch] ?? overview.overdue.total);
  const overdueItems: BarListItem[] = overdueScope.buckets.map((b) => {
    const href = overdueBucketLink(b, scopeBranch);
    const args = { bucket: bucketLabel(b.bucket), amount: formatVnd(b.amountVnd), students: b.studentCount, enrolments: b.enrolmentCount };
    return {
      key: b.bucket,
      label: bucketLabel(b.bucket),
      value: b.amountVnd,
      valueText: t("charts.overdueValue", { amount: short(b.amountVnd), students: b.studentCount }),
      href,
      ariaLabel: t(href ? "charts.overdueLabelOpen" : "charts.overdueLabel", args),
      testId: `money-overdue-${b.bucket}`,
    };
  });

  // Branch comparison for the chosen month.
  const compare = overview.branches.length > 1;
  const names = new Map(overview.branches.map((b) => [b.id, b.name]));
  const branchChart: ChartGroup[] = compare
    ? moneyBranchGroups(overview, MONEY_COMPARE_SERIES).map((g) => ({
        key: g.key,
        label: names.get(g.key) ?? "",
        cells: MONEY_COMPARE_SERIES.map((s) => cell(s, g.values[s.key], names.get(g.key) ?? "", moneyDrillHref(s.drill, g.values[s.key], overview.month, g.key), `money-bar-branch-${s.key}-${g.key}`, open(overview.month))),
      }))
    : [];

  return (
    <>
      <section aria-label={t("cards.label", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })} className="flex flex-col gap-3" data-testid="money-cards">
        <h2 className="text-lg font-semibold">{t("cards.label", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })}</h2>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
          {cards.map(({ series: s, value, provisional, changes }) => (
            <FigureCard
              key={s.key}
              label={cardLabel(s)}
              text={short(value)}
              fullText={formatVnd(value)}
              value={value}
              href={moneyDrillHref(s.drill, value, overview.month, scopeBranch)}
              testId={`money-kpi-${s.key}`}
              valueTestId={`money-kpi-value-${s.key}`}
              badge={provisional ? t("provisional") : undefined}
              note={s.key === "overdue" ? t("cards.overdueAsOf", { date: today }) : undefined}
              changes={changes.map((c) => ({ testId: `money-kpi-change-${c.label}-${s.key}`, content: changeLine(s, c) }))}
            />
          ))}
        </dl>
        {provisionalMonth === overview.month ? (
          <p className="text-xs text-muted-foreground" data-testid="money-current-month-note">
            {t("provisional")}: {t("currentMonthOpen")}
          </p>
        ) : null}
        {overview.noPriceCount > 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="money-no-price-note">
            {t("noPriceNote", { count: overview.noPriceCount })}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">{t("charts.legendHint")}</p>
      </section>

      {MONEY_CHART_IDS.map(trend)}

      <section aria-labelledby="money-overdue-title" className="flex flex-col gap-3" data-testid="money-overdue">
        <h2 id="money-overdue-title" className="text-lg font-semibold">
          {t("figures.overdue")}
        </h2>
        {overdueScope.total.amountVnd > 0 ? (
          <BarList items={overdueItems} caption={t("charts.overdueCaption", { date: today })} testId="money-chart-overdue" />
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="money-overdue-none">
            {t("charts.overdueNone")}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{t("charts.overdueHint")}</p>
      </section>

      {compare ? (
        <section aria-label={t("charts.branchesCaption", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })} className="flex flex-col gap-3" data-testid="money-branches">
          <GroupedBars series={chartSeriesOf(MONEY_COMPARE_SERIES)} groups={branchChart} layout="rows" caption={t("charts.branchesCaption", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) })} testId="money-chart-branches" />
        </section>
      ) : null}

      <details className="group" data-testid="money-data">
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">{t("table.show")}</summary>
        <div className="mt-4 flex flex-col gap-6">
          <MoneyTable id="all" scope={t("table.scopeAll")} overview={overview} pick={(m) => m.total} />
          {compare ? overview.branches.map((b) => <MoneyTable key={b.id} id={b.id} scope={b.name} overview={overview} pick={(m) => m.byBranch[b.id]} />) : null}
        </div>
      </details>
    </>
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
