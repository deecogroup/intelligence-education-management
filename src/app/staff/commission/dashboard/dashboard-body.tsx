import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { ColumnTrend, type ColumnTrendBar } from "@/components/charts/column-trend";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { periodChange } from "@/components/charts/figures";
import { KpiRow, KpiTile } from "@/components/charts/kpi-tile";
import { seriesByKey } from "@/features/sales-dashboard/series";
import { branchBarHref, chartHasData, chartMonthCount, combineMonthly, monthlyFigures, periodTotals, splitPeriod, trendMonthHref, type MonthFigures, type TrendView } from "@/features/sales-dashboard/trend";
import type { BranchDashboard, SalesDashboard, SalesTrend } from "@/features/sales-dashboard/types";
import { progressPercent } from "@/features/sales-targets/form";
import { formatVnd } from "@/lib/format/money";
import { LeaderboardList, SourceList, StageList } from "./charts";
import { ProgressBar } from "@/components/charts/progress-bar";
import { useDelta, useShortVnd } from "./parts";
import { TeamTable } from "./team-table";
import { BoardTable, BranchTable, Folded, MonthlyTable, SourceTable, StageTable } from "./tables";

// Sales dashboard as an analytics dashboard (issue #388, docs/design/report-dashboards.md): tiles (Doanh số, Ghi danh,
// Tiến độ chỉ tiêu with its progress bar, Hoa hồng) with a change chip against the previous period and a sparkline,
// columns of Doanh số per month with the target as a dashed line (only for months that have one), then panels: the
// branch comparison (managers, more than one branch), and per branch the leaderboard, the pipeline and the conversion
// by source, with the tables folded away as the text alternative. Synchronous server component, no client state, so a
// render test covers it without a database. Sales get their own figures only (the trend read and the leaderboard are
// already narrowed to them, and a colleague's id never reaches the page); every figure of every tile comes from the
// same monthly figures as the chart and the folded table.
type Props = {
  isSales: boolean;
  data: SalesDashboard;
  trend: SalesTrend;
  view: TrendView;
  /** A manager looking at one person (`salesUserId=`) who has figures in view. */
  focus: { id: string; name: string } | null;
  /** Branches where the user may set targets (managers only; sales never get the link). */
  canSetTargets: ReadonlyMap<string, boolean>;
};

export function SalesDashboardBody({ isSales, data, trend, view, focus, canSetTargets }: Props) {
  const t = useTranslations("salesDashboard");
  const r = useTranslations("reportDashboard");
  const short = useShortVnd();
  const focusId = focus?.id ?? null;
  const shown: BranchDashboard[] = focusId ? data.branches.filter((b) => b.people.some((p) => p.salesUserId === focusId)) : data.branches;
  const showBranchName = data.branches.length > 1;
  const monthText = (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
  const monthShort = (m: string) => `${m.slice(5)}/${m.slice(0, 4)}`;
  const countText = (n: number) => t("cards.enrolmentCount", { count: n });
  const delta = useDelta(formatVnd);
  const deltaCount = useDelta(countText);

  // One monthly series per branch in view (the person's when one is chosen, the caller's own for sales), then added up.
  const scopeOf = (b: BranchDashboard) => ({ branchId: b.branchId, salesUserId: isSales ? (b.people[0]?.salesUserId ?? null) : focusId });
  const perBranch = new Map(shown.map((b) => [b.branchId, monthlyFigures(trend, scopeOf(b), data.enrolmentCounts)] as const));
  const all = combineMonthly([...perBranch.values()]);
  const { previous, current } = splitPeriod(all, view.count);
  const total = periodTotals(current);
  const before = periodTotals(previous);
  const hasPrevious = previous.length > 0;
  const unfinished = view.month === view.currentMonth;
  const spark = (f: (m: MonthFigures) => number): number[] | undefined => (view.count > 1 ? current.map(f) : undefined);
  const sparkLabel = (v: number[] | undefined, text: (n: number) => string) => (v ? r("sparkSummary", { count: v.length, from: text(v[0]), to: text(v[v.length - 1]) }) : undefined);
  const revenueSpark = spark((m) => m.revenueVnd);
  const enrolmentSpark = spark((m) => m.enrolments);
  const commissionSpark = spark((m) => m.commissionVnd);
  const percent = progressPercent(total.revenueInTargetMonthsVnd, total.revenueTargetVnd);
  const setTarget = !isSales && [...canSetTargets.values()].some(Boolean);
  const name = focus?.name ?? "";

  // Trend: the period's months (at least six), columns of revenue, a dashed target only where a month has one.
  const chartFigures = all.slice(Math.max(0, all.length - chartMonthCount(view.count)));
  const target = seriesByKey("revenueTarget");
  const revenue = seriesByKey("revenue");
  const bars: ColumnTrendBar[] = chartFigures.map((f, i) => {
    const open = f.month === view.currentMonth;
    const scope = monthText(f.month);
    const args = { scope, series: t("trend.series.revenue"), value: formatVnd(f.revenueVnd) };
    const base = f.revenueTargetVnd === null ? t("charts.cellLabel", args) : t("charts.cellLabelTarget", { ...args, target: formatVnd(f.revenueTargetVnd) });
    return {
      key: f.month,
      shortLabel: t(chartFigures.length > 8 ? "charts.monthNumber" : i === 0 || f.month.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(f.month.slice(5)), year: f.month.slice(2, 4) }),
      value: f.revenueVnd,
      valueText: short(f.revenueVnd),
      href: trendMonthHref(f.month, f.revenueVnd, view),
      ariaLabel: open ? `${base}. ${t("charts.currentMonthOpen")}` : base,
      testId: `sd-bar-revenue-${f.month}`,
      target: f.revenueTargetVnd,
      targetTestId: `sd-bar-revenueTarget-${f.month}`,
      provisional: open,
    };
  });
  const range = t("trend.range", { from: monthShort(chartFigures[0]?.month ?? view.month), to: monthShort(view.month) });
  const previousRange = previous.length > 0 ? t("trend.previousRange", { from: monthShort(previous[0].month), to: monthShort(previous[previous.length - 1].month) }) : null;

  // Branch comparison: the period's revenue per branch, ranked, with the share of the total.
  const compare =
    !isSales && !focusId && shown.length > 1
      ? shown.map((b) => {
          const figures = splitPeriod(perBranch.get(b.branchId) ?? [], view.count).current;
          const totals = periodTotals(figures);
          return { id: b.branchId, name: b.branchName, revenueVnd: totals.revenueVnd, revenueTargetVnd: totals.revenueTargetVnd };
        })
      : [];
  const compareTotal = compare.reduce((n, b) => n + b.revenueVnd, 0);
  const compareItems: BarListItem[] = [...compare]
    .sort((a, b) => b.revenueVnd - a.revenueVnd || a.name.localeCompare(b.name, "vi"))
    .map((b) => {
      const href = branchBarHref(b.id, b.revenueVnd, view);
      const share = compareTotal > 0 ? Math.round((b.revenueVnd * 100) / compareTotal) : null;
      const args = { branch: b.name, amount: formatVnd(b.revenueVnd), target: b.revenueTargetVnd === null ? "" : formatVnd(b.revenueTargetVnd) };
      const label = b.revenueTargetVnd === null ? "compare.rowLabel" : "compare.rowLabelTarget";
      return {
        key: b.id,
        label: b.name,
        value: b.revenueVnd,
        valueText: share === null ? short(b.revenueVnd) : t("compare.value", { amount: short(b.revenueVnd), percent: share }),
        href,
        ariaLabel: href ? `${t(label, args)}. ${t("compare.open")}` : t(label, args),
        testId: `sd-bar-branch-revenue-${b.id}`,
      };
    });

  const tileScope = (own: string, of: string) => (focus ? t(of, { name }) : t(own));
  return (
    <>
      <KpiRow testId="sd-tiles">
        <KpiTile
          testId="sd-revenue"
          label={focus ? t("cards.revenueOf", { name }) : t("cards.revenue")}
          value={short(total.revenueVnd)}
          valueFull={formatVnd(total.revenueVnd)}
          delta={hasPrevious ? delta(periodChange(total.revenueVnd, before.revenueVnd), true) : undefined}
          spark={revenueSpark}
          sparkLabel={sparkLabel(revenueSpark, short)}
          provisionalLabel={unfinished ? r("provisional") : undefined}
        />
        <KpiTile
          testId="sd-enrolments"
          label={focus ? t("cards.enrolmentsOf", { name }) : t("cards.enrolments")}
          value={countText(total.enrolments)}
          delta={hasPrevious ? deltaCount(periodChange(total.enrolments, before.enrolments), true) : undefined}
          note={total.enrolmentTarget === null ? undefined : t("cards.target", { value: countText(total.enrolmentTarget) })}
          spark={enrolmentSpark}
          sparkLabel={sparkLabel(enrolmentSpark, (n) => String(n))}
          provisionalLabel={unfinished ? r("provisional") : undefined}
        />
        <KpiTile
          testId="sd-progress"
          label={t("tiles.progress")}
          value={percent === null ? t("cards.progressNone") : t("tiles.progressValue", { percent })}
          href={total.revenueTargetVnd === null && setTarget ? "/staff/commission/targets" : null}
          note={
            <span className="flex w-full min-w-0 flex-col gap-1">
              <ProgressBar percent={percent} label={t("tiles.progress")} />
              <span data-testid="sd-progress-target">{total.revenueTargetVnd === null ? (setTarget ? t("cards.setTarget") : t("cards.noTarget")) : t("cards.target", { value: formatVnd(total.revenueTargetVnd) })}</span>
            </span>
          }
        />
        <KpiTile
          testId="sd-commission"
          label={isSales ? t("tiles.commissionMine") : tileScope("tiles.commission", "tiles.commissionOf")}
          value={short(total.commissionVnd)}
          valueFull={formatVnd(total.commissionVnd)}
          delta={hasPrevious ? delta(periodChange(total.commissionVnd, before.commissionVnd), true) : undefined}
          spark={commissionSpark}
          sparkLabel={sparkLabel(commissionSpark, short)}
          provisionalLabel={r("provisional")}
        />
      </KpiRow>

      {chartHasData(chartFigures) ? (
        <DashboardPanel
          testId="sd-trend"
          title={t("trend.title")}
          subtitle={range}
          helpLabel={r("help")}
          help={
            <div className="flex flex-col gap-2">
              <p>{t("trend.help")}</p>
              <p>{data.enrolmentCounts === "new_only" ? t("cards.countedNote") : t("cards.countedBoth")}</p>
              {previousRange ? <p data-testid="sd-previous-period">{previousRange}</p> : null}
            </div>
          }
        >
          <ColumnTrend
            series={{ label: t(`trend.series.${revenue.i18nKey}`), color: revenue.color, pattern: revenue.pattern }}
            target={{ label: t(`trend.series.${target.i18nKey}`), color: target.color }}
            bars={bars}
            caption={t("trend.caption")}
            provisionalLabel={t("charts.currentMonthOpen")}
            testId="sd-chart-revenue"
          />
        </DashboardPanel>
      ) : null}

      {compare.length > 1 ? (
        <PanelGrid>
          <DashboardPanel testId="sd-compare" title={t("compare.title")} subtitle={t("compare.subtitle", { range })} helpLabel={r("help")} help={<p>{t("compare.hint")}</p>}>
            <BarList framed={false} items={compareItems} caption={t("compare.caption", { range })} testId="sd-chart-branches" />
          </DashboardPanel>
        </PanelGrid>
      ) : null}

      {shown.map((b) => {
        const id = b.branchId;
        const person = isSales ? b.people[0] : focusId ? b.people.find((p) => p.salesUserId === focusId) : undefined;
        const pipeline = person ? person.pipeline : (b.total?.pipeline ?? []);
        const conversion = person ? person.conversion : (b.total?.conversion ?? []);
        const unassigned = !isSales && !focusId ? b.total?.unassignedPipeline : undefined;
        const scope = { branchId: id, assigned: isSales ? "me" : (person?.salesUserId ?? null) };
        const panelSubtitle = showBranchName ? `${b.branchName} · ${monthText(view.month)}` : monthText(view.month);
        const monthly = (perBranch.get(id) ?? []).slice(-chartMonthCount(view.count));
        const showAmounts = !isSales;
        return (
          <section key={id} className="flex flex-col gap-3 lg:gap-4" aria-label={showBranchName ? b.branchName : t("title")} data-testid={`sd-branch-${id}`}>
            <PanelGrid>
              <DashboardPanel testId={`sd-board-panel-${id}`} title={t("leaderboard.title")} subtitle={panelSubtitle} helpLabel={r("help")} help={<p>{isSales ? t("leaderboard.helpMine") : t("leaderboard.help")}</p>}>
                <LeaderboardList entries={b.leaderboard} showAmounts={showAmounts} branchId={id} view={view} testId="sd-leaderboard" notRanked={isSales && person?.rank === null} />
              </DashboardPanel>
              <DashboardPanel testId={`sd-pipeline-panel-${id}`} title={t("pipeline.title")} subtitle={panelSubtitle} helpLabel={r("help")} help={<p>{t("pipeline.note")}</p>}>
                <StageList stages={pipeline} scope={scope} unassigned={unassigned} emptyTitle={t(isSales ? "pipeline.empty.title" : "pipeline.empty.titleTeam")} testId="sd-pipeline" />
              </DashboardPanel>
              <DashboardPanel testId={`sd-conversion-panel-${id}`} title={t("conversion.title")} subtitle={panelSubtitle} helpLabel={r("help")} help={<p>{t("conversion.note")}</p>}>
                <SourceList rows={conversion} scope={scope} testId="sd-conversion" />
              </DashboardPanel>
            </PanelGrid>
            <Folded id={`sd-data-${id}`} testId={`sd-data-${id}`}>
              <MonthlyTable figures={monthly} currentMonth={view.currentMonth} tid={id} />
              <StageTable stages={pipeline} tid={id} />
              <SourceTable rows={conversion} tid={id} />
              <BoardTable entries={b.leaderboard} showAmounts={showAmounts} tid={id} />
              {isSales ? null : <TeamTable branch={b} focus={person} month={view.month} months={view.count} />}
            </Folded>
          </section>
        );
      })}
      {compare.length > 1 ? (
        <Folded id="sd-data-branches" testId="sd-data-branches">
          <BranchTable branches={compare} />
        </Folded>
      ) : null}
    </>
  );
}
