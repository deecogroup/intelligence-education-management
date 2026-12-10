import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { EmptyState } from "@/components/ui/empty-state";
import { conversionPercent } from "@/features/sales-dashboard/compute";
import { seriesOf, TREND_CHARTS, visibleSeries, type TrendChartKey, type TrendSeries } from "@/features/sales-dashboard/series";
import {
  branchBarHref,
  chartHasData,
  personHref,
  seriesValue,
  sourceLeadsHref,
  stageLeadsHref,
  trendLegendHref,
  trendMonthHref,
  type MonthFigures,
  type TrendView,
} from "@/features/sales-dashboard/trend";
import type { LeaderboardEntry, SourceConversion, StageCount } from "@/features/sales-dashboard/types";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { useShortVnd } from "./parts";

// Sales dashboard charts (issue #324, docs/specs/reports.md): two grouped-bar trends (revenue and enrolments, six
// months, each with its own target series "Chỉ tiêu"), a branch comparison against target, and bar lists for the
// pipeline, the conversion by source and the leaderboard. Server components, no client state. Money is compact on
// the bars and full in every accessible name and in the folded tables.
const LEGEND_ITEM = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
const FOCUS = "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";

function useMonthText() {
  const t = useTranslations("salesDashboard");
  return (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
}

function Legend({ chart, view, tid, hasOpenMonth }: { chart: TrendChartKey; view: TrendView; tid: string; hasOpenMonth: boolean }) {
  const t = useTranslations("salesDashboard");
  return (
    <ul aria-label={t("trend.legendLabel")} className="flex flex-wrap gap-2" data-testid={`sd-legend-chart-${chart}-${tid}`}>
      {seriesOf(chart).map((s) => {
        const hidden = view.hide.includes(s.key);
        const href = trendLegendHref(view, s.key);
        const name = t(`trend.series.${s.i18nKey}`);
        const content = (
          <>
            <SeriesSwatch color={s.color} pattern={s.pattern} outline={hidden} />
            <span className={cn("text-sm", hidden && "text-muted-foreground line-through")}>{name}</span>
          </>
        );
        const common = {
          "data-testid": `sd-legend-${s.key}-${tid}`,
          "data-state": hidden ? "hidden" : "shown",
        } as const;
        return (
          <li key={s.key}>
            {href ? (
              <Link href={href} aria-label={t(hidden ? "trend.showSeries" : "trend.hideSeries", { series: name })} className={cn(LEGEND_ITEM, FOCUS)} {...common}>
                {content}
              </Link>
            ) : (
              <span className={LEGEND_ITEM} {...common}>
                {content}
              </span>
            )}
          </li>
        );
      })}
      {hasOpenMonth ? (
        <li>
          <span className={cn(LEGEND_ITEM, "border-dashed")} data-testid={`sd-legend-open-${chart}-${tid}`}>
            <ProvisionalSwatch />
            <span className="text-sm">{t("charts.currentMonthOpen")}</span>
          </span>
        </li>
      ) : null}
    </ul>
  );
}

/** The two trends of one branch (or one person): nothing is drawn for a chart with no figure and no target. */
export function TrendCharts({ figures, view, tid }: { figures: MonthFigures[]; view: TrendView; tid: string }) {
  const t = useTranslations("salesDashboard");
  const monthText = useMonthText();
  const short = useShortVnd();
  const charts = TREND_CHARTS.filter((c) => chartHasData(seriesOf(c), figures));
  if (charts.length === 0) return null;
  const hasOpenMonth = figures.some((f) => f.month === view.currentMonth);
  const last = view.month;
  const render = (chart: TrendChartKey) => {
    const shown = visibleSeries(seriesOf(chart), view.hide);
    const money = chart === "revenue";
    const text = (v: number) => (money ? short(v) : String(v));
    const full = (v: number) => (money ? formatVnd(v) : t("charts.enrolmentCount", { count: v }));
    const chartSeries: ChartSeries[] = shown.map((s) => ({
      key: s.key,
      label: t(`trend.series.${s.i18nKey}`),
      shortLabel: t(`trend.shortSeries.${s.i18nKey}`),
      color: s.color,
      pattern: s.pattern,
    }));
    const cell = (s: TrendSeries, f: MonthFigures) => {
      const value = seriesValue(s, f);
      if (value === null) return [];
      const provisional = !s.target && f.month === view.currentMonth;
      const scope = monthText(f.month);
      const series = t(`trend.series.${s.i18nKey}`);
      return [
        {
          seriesKey: s.key,
          value,
          valueText: text(value),
          href: s.target ? null : trendMonthHref(f.month, value, view),
          ariaLabel: provisional
            ? t("charts.cellLabelOpen", {
                series,
                scope,
                value: full(value),
                note: t("charts.currentMonthOpen"),
              })
            : t("charts.cellLabel", { series, scope, value: full(value) }),
          testId: `sd-bar-${s.key}-${f.month}-${tid}`,
          provisional,
        },
      ];
    };
    const groups: ChartGroup[] = figures.map((f, i) => ({
      key: f.month,
      label: monthText(f.month),
      shortLabel: t(i === 0 || f.month.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(f.month.slice(5)), year: f.month.slice(2, 4) }),
      note: f.month === view.currentMonth ? t("charts.currentMonthOpen") : undefined,
      cells: shown.flatMap((s) => cell(s, f)),
    }));
    return (
      <div key={chart} className="flex min-w-0 flex-col gap-2" data-testid={`sd-trend-${chart}-${tid}`}>
        <Legend chart={chart} view={view} tid={tid} hasOpenMonth={hasOpenMonth} />
        <GroupedBars
          series={chartSeries}
          groups={groups}
          layout="columns-from-lg"
          caption={t(chart === "revenue" ? "trend.revenueCaption" : "trend.enrolmentsCaption")}
          testId={`sd-chart-${chart}-${tid}`}
        />
      </div>
    );
  };
  return (
    <section id={`sd-trend-${tid}`} aria-labelledby={`sd-trend-title-${tid}`} className="flex scroll-mt-4 flex-col gap-3" data-testid={`sd-trend-${tid}`}>
      <h3 id={`sd-trend-title-${tid}`} className="text-base font-semibold">
        {t("trend.title", { month: last.slice(5), year: last.slice(0, 4) })}
      </h3>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{charts.map(render)}</div>
      <p className="text-xs text-muted-foreground">
        {t("trend.hint")} {t("trend.legendHint")}
      </p>
    </section>
  );
}

export type CompareBranch = {
  id: string;
  name: string;
  revenueVnd: number;
  revenueTargetVnd: number | null;
};

/** Revenue against target per branch for the chosen month; the caller decides who may see it (more than one branch, not sales). */
export function BranchCompare({ branches, view }: { branches: CompareBranch[]; view: TrendView }) {
  const t = useTranslations("salesDashboard");
  const monthText = useMonthText();
  const short = useShortVnd();
  const shown = visibleSeries(seriesOf("revenue"), view.hide);
  const chartSeries: ChartSeries[] = shown.map((s) => ({
    key: s.key,
    label: t(`trend.series.${s.i18nKey}`),
    shortLabel: t(`trend.shortSeries.${s.i18nKey}`),
    color: s.color,
    pattern: s.pattern,
  }));
  const groups: ChartGroup[] = branches.map((b) => ({
    key: b.id,
    label: b.name,
    cells: shown.flatMap((s) => {
      const value = s.target ? b.revenueTargetVnd : b.revenueVnd;
      if (value === null) return [];
      return [
        {
          seriesKey: s.key,
          value,
          valueText: short(value),
          href: s.target ? null : branchBarHref(b.id, value, view),
          ariaLabel: t("charts.cellLabel", {
            series: t(`trend.series.${s.i18nKey}`),
            scope: b.name,
            value: formatVnd(value),
          }),
          testId: `sd-bar-branch-${s.key}-${b.id}`,
        },
      ];
    }),
  }));
  return (
    <section aria-labelledby="sd-compare-title" className="flex flex-col gap-3" data-testid="sd-compare">
      <h2 id="sd-compare-title" className="text-lg font-semibold">
        {t("compare.title")}
      </h2>
      <GroupedBars series={chartSeries} groups={groups} layout="rows" caption={t("compare.caption", { month: monthText(view.month) })} testId="sd-chart-branches" />
      <p className="text-xs text-muted-foreground">{t("compare.hint")}</p>
    </section>
  );
}

const percentOf = (n: number, all: number) => (all > 0 ? Math.round((n * 100) / all) : 0);

export function StageList({
  stages,
  scope,
  unassigned,
  emptyTitle,
  testId,
}: {
  stages: StageCount[];
  scope: { branchId: string; assigned: string | null };
  unassigned?: StageCount[];
  emptyTitle: string;
  testId: string;
}) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  const all = stages.reduce((a, s) => a + s.count, 0);
  if (all === 0) return <EmptyState title={emptyTitle} className="py-6" />;
  const unassignedCount = (unassigned ?? []).reduce((a, s) => a + s.count, 0);
  const items: BarListItem[] = stages.map((s) => {
    const href = stageLeadsHref(s.stage, s.count, scope);
    const args = {
      stage: tl(`stages.${s.stage}`),
      count: s.count,
      percent: percentOf(s.count, all),
    };
    return {
      key: s.stage,
      label: args.stage,
      value: s.count,
      valueText: t("barLists.stageValue", args),
      href,
      ariaLabel: t(href ? "barLists.stageLabelOpen" : "barLists.stageLabel", args),
      testId: `${testId}-${s.stage}`,
    };
  });
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <BarList items={items} caption={t("barLists.stageCaption")} testId={`${testId}-chart`} />
      {unassignedCount > 0 ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-unassigned`}>
          {t("pipeline.unassigned")}: <span className="font-medium tabular-nums">{unassignedCount.toLocaleString("vi-VN")}</span>
        </p>
      ) : null}
    </div>
  );
}

export const sourceName = (r: SourceConversion, t: (k: string) => string, unknown: string) => r.name ?? (r.systemKey ? t(`sources.${r.systemKey}`) : unknown);

export function SourceList({ rows, scope, testId }: { rows: SourceConversion[]; scope: { branchId: string; assigned: string | null }; testId: string }) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  if (rows.length === 0) return <EmptyState title={t("conversion.empty")} className="py-6" />;
  const items: BarListItem[] = rows.map((r) => {
    const percent = conversionPercent(r.enrolled, r.leads);
    const source = sourceName(r, (k) => tl(k as "sources.walk_in"), t("conversion.unknownSource"));
    const href = sourceLeadsHref(r.leadSourceId, r.leads, scope);
    const args = {
      source,
      enrolled: r.enrolled,
      leads: r.leads,
      percent: percent ?? 0,
    };
    const label = percent === null ? (href ? "barLists.sourceLabelNoneOpen" : "barLists.sourceLabelNone") : href ? "barLists.sourceLabelOpen" : "barLists.sourceLabel";
    return {
      key: r.leadSourceId ?? "none",
      label: source,
      value: r.leads,
      valueText: percent === null ? t("conversion.rowNone", args) : t("conversion.row", args),
      href,
      ariaLabel: t(label, args),
      testId: `${testId}-row`,
    };
  });
  return (
    <div data-testid={testId}>
      <BarList items={items} caption={t("barLists.sourceCaption")} testId={`${testId}-chart`} />
    </div>
  );
}

/**
 * The ranking as a bar list, sorted by rank (the service's order). Managers see the amounts (bar and compact label, full
 * amount in the accessible name) and each row opens that person's dashboard; sales see rank and name only: no amount, no
 * bar length, no link. The own row is marked with the word "Bạn" and an outline.
 */
export function LeaderboardList({
  entries,
  showAmounts,
  branchId,
  view,
  testId,
  notRanked,
}: {
  entries: LeaderboardEntry[];
  showAmounts: boolean;
  branchId: string;
  view: TrendView;
  testId: string;
  notRanked?: boolean;
}) {
  const t = useTranslations("salesDashboard");
  const short = useShortVnd();
  if (entries.length === 0) return <EmptyState title={t("leaderboard.empty")} className="py-6" />;
  // Keyed by rank (never by user id: a sales caller's page must not carry a colleague's id in its flight data).
  const items: BarListItem[] = entries.map((e, i) => {
    const amount = showAmounts ? e.revenueVnd : null;
    const href = amount !== null && e.salesUserId ? personHref(branchId, e.salesUserId, amount, view) : null;
    const args = { rank: e.rank, name: e.salesName };
    let ariaLabel: string;
    if (amount === null) ariaLabel = t(e.isMe ? "barLists.boardLabelMineMe" : "barLists.boardLabelMine", args);
    else if (e.isMe) ariaLabel = t(href ? "barLists.boardLabelMeOpen" : "barLists.boardLabelMe", { ...args, amount: formatVnd(amount) });
    else
      ariaLabel = t(href ? "barLists.boardLabelOpen" : "barLists.boardLabel", {
        ...args,
        amount: formatVnd(amount),
      });
    return {
      key: `${i}-${e.rank}`,
      label: t(e.isMe ? "barLists.boardRowMe" : "barLists.boardRow", args),
      value: amount ?? 0,
      valueText: amount === null ? "" : short(amount),
      highlight: e.isMe,
      href,
      ariaLabel,
      testId: `${testId}-row`,
    };
  });
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <BarList items={items} caption={t(showAmounts ? "barLists.boardCaption" : "barLists.boardCaptionMine")} testId={`${testId}-chart`} />
      {notRanked ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-not-ranked`}>
          {t("leaderboard.notRanked")}
        </p>
      ) : null}
    </div>
  );
}
