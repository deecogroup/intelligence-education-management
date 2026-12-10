import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import type { CommissionSummaryRow } from "@/features/commission/service";
import { OWN_SERIES, TEAM_SERIES, visibleTeamSeries, type CommissionSeries, type CommissionStage } from "@/features/commission/series";
import {
  branchBarHref,
  hasFigures,
  hasProvisional,
  legendHref,
  personFigures,
  personLinesHref,
  stageValue,
  statementsHref,
  trendBarHref,
  type BranchFigures,
  type CommissionTrend,
  type MonthFigures,
  type OwnMonthFigures,
  type TrendView,
} from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { useShortVnd } from "./overview-parts";

// Commission overview charts (issue #325, docs/specs/reports.md): a six-month trend of approved, draft and not-yet-filed
// commission (drafts and unfiled amounts are provisional: pattern, dashed outline and the word, apart from approved), a
// ranking per salesperson, a branch comparison, and a salesperson's own small trend. Server components. Money is compact
// on the bars and full in every accessible name and in the folded tables.
const LEGEND_ITEM = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
const FOCUS = "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none";

function useMonthText() {
  const t = useTranslations("commission");
  return (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
}

const seriesLabel = (t: (k: string) => string, s: CommissionSeries) => ({ label: t(`series.${s.key}.label`), shortLabel: t(`series.${s.key}.short`) });

function Legend({ series, view, anyProvisional, tid, links }: { series: readonly CommissionSeries[]; view: TrendView; anyProvisional: boolean; tid: string; links: boolean }) {
  const t = useTranslations("commission");
  const hiddenKeys = view.hide as readonly string[];
  return (
    <ul aria-label={t("charts.legendLabel")} className="flex flex-wrap gap-2" data-testid={`cm-legend-${tid}`}>
      {series.map((s) => {
        const hidden = hiddenKeys.includes(s.key);
        const href = links ? legendHref(view, s.key as CommissionStage) : null;
        const name = t(`series.${s.key}.label`);
        const content = (
          <>
            <SeriesSwatch color={s.color} pattern={s.pattern} outline={hidden} />
            <span className={cn("text-sm", hidden && "text-muted-foreground line-through")}>{name}</span>
          </>
        );
        const common = { "data-testid": `cm-legend-${s.key}-${tid}`, "data-state": hidden ? "hidden" : "shown" } as const;
        return (
          <li key={s.key}>
            {href ? (
              <Link href={href} aria-label={t(hidden ? "charts.showSeries" : "charts.hideSeries", { series: name })} className={cn(LEGEND_ITEM, FOCUS)} {...common}>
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
      {anyProvisional ? (
        <li>
          <span className={cn(LEGEND_ITEM, "border-dashed")} data-testid={`cm-legend-provisional-${tid}`}>
            <ProvisionalSwatch />
            <span className="text-sm">{t("charts.provisional")}</span>
          </span>
        </li>
      ) : null}
    </ul>
  );
}

function monthGroupLabels(t: ReturnType<typeof useTranslations>, month: string, i: number) {
  return t(i === 0 || month.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(month.slice(5)), year: month.slice(2, 4) });
}

/** The six months of commission for the team's view: approved, draft and not-yet-filed as separate series. Nothing is drawn when there is no figure at all. */
export function TeamTrend({ figures, view }: { figures: MonthFigures[]; view: TrendView }) {
  const t = useTranslations("commission");
  const monthText = useMonthText();
  const short = useShortVnd();
  const shown = visibleTeamSeries(view.hide);
  const stages = shown.map((s) => s.key as CommissionStage);
  if (!hasFigures(figures, stages)) return null;
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, ...seriesLabel(t, s), color: s.color, pattern: s.pattern }));
  const groups: ChartGroup[] = figures.map((f, i) => {
    const open = f.month === view.currentMonth;
    return {
      key: f.month,
      label: monthText(f.month),
      shortLabel: monthGroupLabels(t, f.month, i),
      note: open ? t("charts.currentMonthOpen") : undefined,
      cells: shown.map((s) => {
        const stage = s.key as CommissionStage;
        const value = stageValue(stage, f);
        const series = t(`series.${s.key}.label`);
        const scope = monthText(f.month);
        return {
          seriesKey: s.key,
          value,
          valueText: short(value),
          href: trendBarHref(stage, f.month, value, view),
          ariaLabel: open ? t("charts.cellLabelOpen", { series, scope, value: formatVnd(value), note: t("charts.currentMonthOpen") }) : t("charts.cellLabel", { series, scope, value: formatVnd(value) }),
          testId: `cm-bar-${s.key}-${f.month}`,
          provisional: s.provisional,
        };
      }),
    };
  });
  const anyProvisional = shown.some((s) => s.provisional && figures.some((f) => stageValue(s.key as CommissionStage, f) !== 0));
  const last = view.month;
  return (
    <section aria-labelledby="cm-trend-title" className="flex scroll-mt-4 flex-col gap-3" data-testid="cm-trend">
      <h2 id="cm-trend-title" className="text-lg font-semibold">
        {t("trend.title", { month: last.slice(5), year: last.slice(0, 4) })}
      </h2>
      <Legend series={TEAM_SERIES} view={view} anyProvisional={anyProvisional} tid="team" links />
      <GroupedBars series={chartSeries} groups={groups} layout="columns-from-lg" caption={t("trend.caption")} testId="cm-chart-trend" />
      <p className="text-xs text-muted-foreground">
        {t("trend.hint")} {t("charts.legendHint")}
      </p>
    </section>
  );
}

/**
 * Commission per salesperson, highest first. A row whose amount includes drafts or commission not on a statement is
 * drawn with the stripe pattern and says "Tạm tính"; a row opens that person's lines of the month (the drill-down).
 * Keyed by position, not by user id.
 */
export function PersonRanking({ rows, trend, view, showBranch }: { rows: CommissionSummaryRow[]; trend: CommissionTrend; view: TrendView; showBranch: boolean }) {
  const t = useTranslations("commission");
  const monthText = useMonthText();
  const short = useShortVnd();
  const sorted = [...rows].sort((a, b) => b.amountVnd - a.amountVnd || a.salesName.localeCompare(b.salesName, "vi") || a.branchName.localeCompare(b.branchName, "vi"));
  const items: BarListItem[] = sorted.map((r, i) => {
    const f = personFigures(trend, view.month, r.branchId, r.salesUserId);
    const provisional = hasProvisional(f);
    const href = personLinesHref({ month: view.month, branchId: view.branchId, salesUserId: r.salesUserId, amount: r.amountVnd });
    const name = showBranch ? t("rank.rowName", { name: r.salesName, branch: r.branchName }) : r.salesName;
    const ariaLabel = [t("rank.label", { name, amount: formatVnd(r.amountVnd) }), provisional ? t("rank.provisionalNote") : "", href ? t("rank.open") : ""].filter(Boolean).join(" ");
    return {
      key: String(i),
      label: name,
      value: r.amountVnd,
      valueText: provisional ? `${short(r.amountVnd)} · ${t("charts.provisional")}` : short(r.amountVnd),
      pattern: provisional ? "diagonal" : "solid",
      href,
      ariaLabel,
      testId: `cm-rank-row-${i}`,
    };
  });
  return (
    <section aria-labelledby="cm-rank-title" className="flex flex-col gap-3" data-testid="cm-rank">
      <h2 id="cm-rank-title" className="text-lg font-semibold">
        {t("rank.title")}
      </h2>
      <BarList items={items} caption={t("rank.caption", { month: monthText(view.month) })} testId="cm-chart-rank" />
      <p className="text-xs text-muted-foreground">{t("rank.hint")}</p>
    </section>
  );
}

/** One group per branch (the selected month) with the three series; only for a user who has more than one branch in view. */
export function BranchCompare({ branches, view }: { branches: (BranchFigures & { name: string })[]; view: TrendView }) {
  const t = useTranslations("commission");
  const monthText = useMonthText();
  const short = useShortVnd();
  const shown = visibleTeamSeries(view.hide);
  const chartSeries: ChartSeries[] = shown.map((s) => ({ key: s.key, ...seriesLabel(t, s), color: s.color, pattern: s.pattern }));
  const groups: ChartGroup[] = branches.map((b, i) => ({
    key: String(i),
    label: b.name,
    cells: shown.map((s) => {
      const stage = s.key as CommissionStage;
      const value = stage === "approved" ? b.approvedVnd : stage === "draft" ? b.draftVnd : b.unfiledVnd;
      return {
        seriesKey: s.key,
        value,
        valueText: short(value),
        href: branchBarHref(stage, b.branchId, value, view),
        ariaLabel: t("charts.cellLabel", { series: t(`series.${s.key}.label`), scope: b.name, value: formatVnd(value) }),
        testId: `cm-bar-branch-${s.key}-${i}`,
        provisional: s.provisional,
      };
    }),
  }));
  return (
    <section aria-labelledby="cm-compare-title" className="flex flex-col gap-3" data-testid="cm-compare">
      <h2 id="cm-compare-title" className="text-lg font-semibold">
        {t("compare.title")}
      </h2>
      <GroupedBars series={chartSeries} groups={groups} layout="rows" caption={t("compare.caption", { month: monthText(view.month) })} testId="cm-chart-branches" />
      <p className="text-xs text-muted-foreground">{t("compare.hint")}</p>
    </section>
  );
}

/**
 * A salesperson's own last six months: their approved statements (each bar opens that month's statement list) and, for
 * the unfinished month only, the running total of their own lines marked provisional. A draft statement never appears:
 * the figures come from approved statements and own lines only.
 */
export function OwnTrend({ figures, view }: { figures: OwnMonthFigures[]; view: TrendView }) {
  const t = useTranslations("commission");
  const monthText = useMonthText();
  const short = useShortVnd();
  const approved = OWN_SERIES[0];
  const running = OWN_SERIES[1];
  const open = (f: OwnMonthFigures) => f.month === view.currentMonth;
  const has = figures.some((f) => f.approvedStatementVnd !== 0 || (open(f) && f.runningVnd !== 0));
  if (!has) return null;
  const showRunning = figures.some(open);
  const series = showRunning ? OWN_SERIES : [approved];
  const chartSeries: ChartSeries[] = series.map((s) => ({ key: s.key, ...seriesLabel(t, s), color: s.color, pattern: s.pattern }));
  const groups: ChartGroup[] = figures.map((f, i) => {
    const scope = monthText(f.month);
    const cells = [
      {
        seriesKey: approved.key,
        value: f.approvedStatementVnd,
        valueText: short(f.approvedStatementVnd),
        href: f.approvedStatementVnd > 0 ? statementsHref({ month: f.month }) : null,
        ariaLabel: t("charts.cellLabel", { series: t(`series.${approved.key}.label`), scope, value: formatVnd(f.approvedStatementVnd) }),
        testId: `cm-bar-${approved.key}-${f.month}`,
        provisional: false,
      },
      ...(open(f)
        ? [
            {
              seriesKey: running.key,
              value: f.runningVnd,
              valueText: short(f.runningVnd),
              href: null,
              ariaLabel: t("charts.cellLabelOpen", { series: t(`series.${running.key}.label`), scope, value: formatVnd(f.runningVnd), note: t("charts.currentMonthOpen") }),
              testId: `cm-bar-${running.key}-${f.month}`,
              provisional: true,
            },
          ]
        : []),
    ];
    return { key: f.month, label: scope, shortLabel: monthGroupLabels(t, f.month, i), note: open(f) ? t("charts.currentMonthOpen") : undefined, cells };
  });
  const last = view.month;
  return (
    <section aria-labelledby="cm-trend-title" className="flex scroll-mt-4 flex-col gap-3" data-testid="cm-trend">
      <h2 id="cm-trend-title" className="text-lg font-semibold">
        {t("trend.title", { month: last.slice(5), year: last.slice(0, 4) })}
      </h2>
      <Legend series={series} view={view} anyProvisional={showRunning && figures.some((f) => open(f) && f.runningVnd > 0)} tid="own" links={false} />
      <GroupedBars series={chartSeries} groups={groups} layout="columns-from-lg" caption={t("trend.captionMine")} testId="cm-chart-trend" />
      <p className="text-xs text-muted-foreground">{t("trend.hintMine")}</p>
    </section>
  );
}
