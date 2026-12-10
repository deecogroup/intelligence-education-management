import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { changeText, compactVnd, periodChange } from "@/components/charts/figures";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { branchGroups, trendGroups } from "@/features/payroll/overview-chart";
import { isProvisional, type BranchPay, type PeriodSummary, type TeacherRank } from "@/features/payroll/overview-model";
import { PAYROLL_SERIES, toggleHidden, visibleSeries, type PayrollSeries, type PayrollSeriesKey } from "@/features/payroll/overview-series";
import { TREND_PERIODS } from "@/features/payroll/overview-chart";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Payroll periods and period overview, chart-first (issue #326, docs/specs/reports.md): figure cards of the period
// with the change against the previous period, a trend of the last six periods (list) or a branch comparison and a
// ranking of teachers (period), and the data folded away as the text alternative. Server components, no client state.
// Approved = solid; drafts are grey with a pattern and always carry their word ("Tạm tính", "Bản nháp"); a total with a
// draft or an unpriced line is labelled provisional. Everything is built from the rows the caller reads, so a branch
// manager's cards, bars and totals never include another branch.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const LINK_CLASS = "rounded-md underline underline-offset-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";

function useMoney() {
  const t = useTranslations("payroll.charts");
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  return { t, short, full: formatVnd };
}

type CardKey = "total" | "teachers" | "sessions" | "draft" | "approved";
const CARD_SERIES: Partial<Record<CardKey, PayrollSeries>> = { draft: PAYROLL_SERIES[1], approved: PAYROLL_SERIES[0] };

function Cards({ period, previous, href, title }: { period: PeriodSummary; previous: PeriodSummary | null; href: string | null; title: string }) {
  const { t, short, full } = useMoney();
  const range = formatDateRange(period.startsOn, period.endsOn);
  const provisional = isProvisional(period);
  const change = (cur: number, prev: number | null, money: boolean) => {
    if (prev === null) return t("noPreviousPeriod");
    const c = changeText(periodChange(cur, prev));
    if (c.kind === "previousZero") return t("previousZero");
    if (c.kind === "none") return t("changeNone");
    const msg = (v: string) => t(c.kind === "up" ? "changeUp" : "changeDown", { change: v, percent: c.percent });
    return (
      <>
        <span aria-hidden="true">
          {c.kind === "up" ? "▲ " : "▼ "}
          {msg(money ? short(c.change) : number.format(c.change))}
        </span>
        <span className="sr-only">{msg(money ? full(c.change) : number.format(c.change))}</span>
      </>
    );
  };
  const cards: { key: CardKey; value: number; text: string; fullText: string; money: boolean; prev: number | null }[] = [
    { key: "total", value: period.totalVnd, text: short(period.totalVnd), fullText: full(period.totalVnd), money: true, prev: previous?.totalVnd ?? null },
    { key: "teachers", value: period.teacherCount, text: t("teachersValue", { count: period.teacherCount }), fullText: t("teachersValue", { count: period.teacherCount }), money: false, prev: previous?.teacherCount ?? null },
    { key: "sessions", value: period.sessionCount, text: t("sessionsValue", { count: period.sessionCount }), fullText: t("sessionsValue", { count: period.sessionCount }), money: false, prev: previous?.sessionCount ?? null },
    { key: "draft", value: period.draftVnd, text: short(period.draftVnd), fullText: full(period.draftVnd), money: true, prev: previous?.draftVnd ?? null },
    { key: "approved", value: period.approvedVnd, text: short(period.approvedVnd), fullText: full(period.approvedVnd), money: true, prev: previous?.approvedVnd ?? null },
  ];
  return (
    <section aria-label={t("cardsLabel", { period: range })} className="flex flex-col gap-3" data-testid="payroll-overview">
      <h2 className="text-lg font-semibold">{title}</h2>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
        {cards.map((c) => {
          const s = CARD_SERIES[c.key];
          const figure = (
            <>
              <span aria-hidden="true">{c.text}</span>
              <span className="sr-only">{c.fullText}</span>
            </>
          );
          return (
            <div key={c.key} className="min-w-0 rounded-lg border p-3" data-testid={`payroll-kpi-${c.key}`}>
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {s ? <SeriesSwatch color={s.color} pattern={s.pattern} /> : null}
                {t(`cards.${c.key}`)}
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums break-words lg:text-2xl" data-testid={`payroll-kpi-value-${c.key}`} data-value={c.value}>
                {href && c.value > 0 ? (
                  <Link href={href} className={cn("inline-flex min-h-touch items-center lg:min-h-8", LINK_CLASS)} aria-label={t("openPeriod", { period: range })}>
                    {figure}
                  </Link>
                ) : (
                  figure
                )}
              </dd>
              <dd className="mt-1 text-xs text-muted-foreground" data-testid={`payroll-kpi-change-${c.key}`}>
                {change(c.value, c.prev, c.money)}
              </dd>
              {c.key === "total" && provisional ? (
                <dd className="mt-1 text-xs font-medium" data-testid="payroll-kpi-provisional">
                  {t("provisionalTotal")}
                </dd>
              ) : null}
              {c.key === "total" && period.unpricedLineCount > 0 ? (
                <dd className="mt-1 text-xs" data-testid="payroll-kpi-unpriced">
                  {t("unpricedNote", { count: period.unpricedLineCount })}
                </dd>
              ) : null}
            </div>
          );
        })}
      </dl>
      {previous ? (
        <p className="text-xs text-muted-foreground" data-testid="payroll-previous-period">
          {t("previousPeriod", { period: formatDateRange(previous.startsOn, previous.endsOn) })}
        </p>
      ) : null}
    </section>
  );
}

function Legend({ hidden, baseHref, provisional = false }: { hidden: readonly PayrollSeriesKey[]; baseHref: (hide: PayrollSeriesKey[]) => string; provisional?: boolean }) {
  const { t } = useMoney();
  return (
    <>
      <ul aria-label={t("legendLabel")} className="flex flex-wrap gap-2" data-testid="payroll-legend">
        {PAYROLL_SERIES.map((s) => {
          const isHidden = hidden.includes(s.key);
          const next = toggleHidden(hidden, s.key);
          const label = t(`series.${s.i18nKey}.label`);
          const content = (
            <>
              <SeriesSwatch color={s.color} pattern={s.pattern} outline={isHidden} />
              <span className={cn("text-sm", isHidden && "text-muted-foreground line-through")}>{label}</span>
            </>
          );
          const cls = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
          const common = { "data-testid": `payroll-legend-${s.key}`, "data-state": isHidden ? "hidden" : "shown" } as const;
          return (
            <li key={s.key}>
              {next ? (
                <Link href={baseHref(next)} aria-label={t(isHidden ? "showSeries" : "hideSeries", { series: label })} className={cn(cls, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")} {...common}>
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
        {provisional ? (
          <li>
            <span className="inline-flex min-h-touch items-center gap-2 rounded-md border border-dashed px-3 lg:min-h-8" data-testid="payroll-legend-provisional">
              <ProvisionalSwatch />
              <span className="text-sm">{t("provisionalLegend")}</span>
            </span>
          </li>
        ) : null}
      </ul>
      <p className="text-xs text-muted-foreground">{t("legendHint")}</p>
    </>
  );
}

function FoldedTable({ children }: { children: ReactNode }) {
  const { t } = useMoney();
  return (
    <details className="group" data-testid="payroll-data">
      <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">{t("showTable")}</summary>
      <div className="mt-4 flex flex-col gap-4">{children}</div>
    </details>
  );
}

const hideQuery = (hide: readonly PayrollSeriesKey[], month?: string | null) => {
  const parts = [...(month ? [`month=${month}`] : []), ...(hide.length > 0 ? [`hide=${hide.join(",")}`] : [])];
  return parts.length > 0 ? `?${parts.join("&")}` : "";
};

/** Payroll > periods: cards of the latest calculated period, then the trend of the last six, with the data folded. */
export function PayrollTrend({ periods, hidden, month = null }: { periods: PeriodSummary[]; hidden: PayrollSeriesKey[]; month?: string | null }) {
  const { t, short, full } = useMoney();
  const latest = periods[0];
  if (!latest) return null;
  const previous = periods[1] ?? null;
  const shown = visibleSeries(hidden);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, label: t(`series.${s.i18nKey}.label`), shortLabel: t(`series.${s.i18nKey}.short`), color: s.color, pattern: s.pattern }));
  const groups: ChartGroup[] = trendGroups(periods, shown, TREND_PERIODS).map(({ period, group }) => {
    const range = formatDateRange(period.startsOn, period.endsOn);
    const unpriced = period.unpricedLineCount > 0;
    const label = t(unpriced ? "periodLabelProvisional" : "periodLabel", { period: range });
    return {
      key: period.id,
      label,
      shortLabel: t(unpriced ? "periodShortProvisional" : "periodShort", { period: range }),
      cells: shown.map((s) => ({
        seriesKey: s.key,
        value: group.values[s.key],
        valueText: short(group.values[s.key]),
        provisional: unpriced,
        href: `/staff/payroll/${period.id}`,
        ariaLabel: t("cellLabel", { series: t(`series.${s.i18nKey}.label`), scope: label, amount: full(group.values[s.key]) }),
        testId: `payroll-bar-${s.key}-${period.id}`,
      })),
    };
  });
  const rows = periods.slice(0, TREND_PERIODS);
  return (
    <div className="flex flex-col gap-6" data-testid="payroll-charts">
      <Cards period={latest} previous={previous} href={`/staff/payroll/${latest.id}`} title={`${t("latestPeriod")}: ${formatDateRange(latest.startsOn, latest.endsOn)}`} />
      <section className="flex flex-col gap-3" aria-label={t("trendCaption")}>
        <Legend hidden={hidden} baseHref={(h) => `/staff/payroll${hideQuery(h, month)}`} provisional={rows.some((p) => p.unpricedLineCount > 0)} />
        <GroupedBars series={chartSeries} groups={groups} layout="columns-from-lg" caption={t("trendCaption")} testId="payroll-chart-trend" />
        <FoldedTable>
          <Table className={STACKED_ON_PHONE} data-testid="payroll-trend-table">
            <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.period")}</TableHead>
                <TableHead className="text-right">{t("table.approved")}</TableHead>
                <TableHead className="text-right">{t("table.draft")}</TableHead>
                <TableHead className="text-right">{t("table.total")}</TableHead>
                <TableHead className="text-right">{t("table.teachers")}</TableHead>
                <TableHead className="text-right">{t("table.sessions")}</TableHead>
                <TableHead className="text-right">{t("table.unpriced")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => {
                const cell = (label: string, text: string | number, testId?: string) => (
                  <TableCell className="text-right tabular-nums max-md:text-left" data-testid={testId}>
                    <span className="mr-2 text-xs text-muted-foreground md:hidden">{label}</span>
                    {text}
                  </TableCell>
                );
                return (
                  <TableRow key={p.id} data-testid="payroll-trend-row" data-period-id={p.id}>
                    <TableCell className="font-medium max-md:w-full">
                      <Link href={`/staff/payroll/${p.id}`} className="underline-offset-4 hover:underline">
                        {formatDateRange(p.startsOn, p.endsOn)}
                      </Link>
                    </TableCell>
                    {cell(t("table.approved"), full(p.approvedVnd), "payroll-trend-approved")}
                    {cell(t("table.draft"), full(p.draftVnd), "payroll-trend-draft")}
                    {cell(t("table.total"), full(p.totalVnd), "payroll-trend-total")}
                    {cell(t("table.teachers"), p.teacherCount)}
                    {cell(t("table.sessions"), p.sessionCount)}
                    {cell(t("table.unpriced"), p.unpricedLineCount)}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </FoldedTable>
      </section>
    </div>
  );
}

const STATE_PATTERN = { approved: "solid", draft: "diagonal", mixed: "diagonal" } as const;

/**
 * Payroll > period: cards with the change against the previous period, the ranking of teachers, with several branches a
 * comparison, then `table` (the statements, unchanged) and the branch figures folded away.
 */
export function PeriodOverview({
  periodId,
  period,
  previous,
  ranks,
  branches,
  compareBranches,
  hidden,
  table,
}: {
  periodId: string;
  period: PeriodSummary;
  previous: PeriodSummary | null;
  ranks: TeacherRank[];
  /** The branches the caller may read (zero bars for a branch without statements). */
  branches: { id: string; name: string }[];
  compareBranches: boolean;
  hidden: PayrollSeriesKey[];
  table: ReactNode;
}) {
  const { t, short, full } = useMoney();
  const range = formatDateRange(period.startsOn, period.endsOn);
  const shown = visibleSeries(hidden);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, label: t(`series.${s.i18nKey}.label`), shortLabel: t(`series.${s.i18nKey}.short`), color: s.color, pattern: s.pattern }));
  const byBranch = new Map<string, BranchPay>(period.branches.map((b) => [b.branchId, b]));
  const branchRows: BranchPay[] = branches.map((b) => byBranch.get(b.id) ?? { branchId: b.id, branchName: b.name, approvedVnd: 0, draftVnd: 0 });
  const groupsOf = branchGroups({ ...period, branches: branchRows }, shown);
  const branchChart: ChartGroup[] = groupsOf.map((g) => {
    const name = branchRows.find((b) => b.branchId === g.key)?.branchName ?? "";
    return {
      key: g.key,
      label: name,
      cells: shown.map((s) => ({
        seriesKey: s.key,
        value: g.values[s.key],
        valueText: short(g.values[s.key]),
        href: null,
        ariaLabel: t("cellLabel", { series: t(`series.${s.i18nKey}.label`), scope: name, amount: full(g.values[s.key]) }),
        testId: `payroll-bar-branch-${s.key}-${g.key}`,
      })),
    };
  });
  const rankItems: BarListItem[] = ranks.map((r) => {
    const state = t(`rankState.${r.state}`);
    return {
      key: r.teacherId,
      label: t("rankName", { name: r.teacherName, state }),
      value: r.totalVnd,
      valueText: short(r.totalVnd),
      pattern: STATE_PATTERN[r.state],
      href: `/staff/payroll/${periodId}/teachers/${r.teacherId}`,
      ariaLabel: t("rankLabel", { name: r.teacherName, amount: full(r.totalVnd), state }),
      testId: `payroll-rank-${r.teacherId}`,
    };
  });
  return (
    <div className="flex flex-col gap-6" data-testid="payroll-charts">
      <Cards period={period} previous={previous} href={null} title={t("overviewTitle", { period: range })} />
      <section className="flex flex-col gap-3" aria-label={t("rankCaption")}>
        <BarList items={rankItems} caption={t("rankCaption")} testId="payroll-chart-rank" />
      </section>
      {compareBranches ? (
        <section className="flex flex-col gap-3" aria-label={t("branchesCaption", { period: range })}>
          <Legend hidden={hidden} baseHref={(h) => `/staff/payroll/${periodId}${hideQuery(h)}`} />
          <GroupedBars series={chartSeries} groups={branchChart} layout="rows" caption={t("branchesCaption", { period: range })} testId="payroll-chart-branches" />
        </section>
      ) : null}
      <FoldedTable>
        {compareBranches ? (
          <Table className={STACKED_ON_PHONE} data-testid="payroll-branch-table">
            <TableCaption className="sr-only">{t("table.branchCaption", { period: range })}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.branch")}</TableHead>
                <TableHead className="text-right">{t("table.approved")}</TableHead>
                <TableHead className="text-right">{t("table.draft")}</TableHead>
                <TableHead className="text-right">{t("table.total")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {branchRows.map((b) => (
                <TableRow key={b.branchId} data-testid="payroll-branch-row" data-branch-id={b.branchId}>
                  <TableCell className="font-medium max-md:w-full">{b.branchName}</TableCell>
                  {([
                    ["approved", b.approvedVnd],
                    ["draft", b.draftVnd],
                    ["total", b.approvedVnd + b.draftVnd],
                  ] as const).map(([k, v]) => (
                    <TableCell key={k} className="text-right tabular-nums max-md:text-left" data-testid={`payroll-branch-${k}`}>
                      <span className="mr-2 text-xs text-muted-foreground md:hidden">{t(`table.${k}`)}</span>
                      {full(v)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        {table}
      </FoldedTable>
    </div>
  );
}
