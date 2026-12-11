import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, compactVnd, periodChange } from "@/components/charts/figures";
import { GroupedBars, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { sharePercent, topRows, TREND_PERIODS, trendGroups } from "@/features/payroll/overview-chart";
import { branchComparisonRows, isProvisional, type PeriodSummary, type TeacherRank } from "@/features/payroll/overview-model";
import { PAYROLL_SERIES } from "@/features/payroll/overview-series";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// Payroll list and period overview as an analytics dashboard (issues #326, #390, docs/design/report-dashboards.md): four tiles
// (total of the period, teachers, drafts, change against the previous period) with a change chip and a sparkline over the last
// periods, a column trend of the total per period (a period with a draft or an unpriced session is provisional: light hatch,
// dashed outline and the word), ranked breakdowns by branch and by teacher with their share, and the data folded away as the
// text alternative. Everything is built from the rows the caller reads (a branch manager's tiles, bars, shares and totals never
// include another branch). The periods, not months presets, drive the page: `periods[0]` is the period in focus, older ones
// follow. Server component, no client state.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TOP_ROWS = 6;
const SECTION_LINK = "inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8";
const STATE_PATTERN = { approved: "solid", draft: "light", mixed: "light" } as const;

export function PayrollDashboard({
  periods,
  mode,
  ranks,
  branches,
  compareBranches,
  tableHref,
  moreTeachersHref,
  help,
}: {
  /** Newest first; the first is the period the tiles and breakdowns describe, up to six feed the trend and the sparklines. */
  periods: PeriodSummary[];
  /** list: the tiles open the period; period: the page is that period, its tiles are plain. */
  mode: "list" | "period";
  ranks: TeacherRank[];
  /** The branches the caller may read (zero bars for a branch without statements). */
  branches: { id: string; name: string; status?: string }[];
  compareBranches: boolean;
  /** The link of the trend panel that opens the folded table. */
  tableHref: string;
  /** Where "N more teachers" leads: the period's folded table of teachers. */
  moreTeachersHref: string;
  help?: ReactNode;
}) {
  const t = useTranslations("payroll.charts");
  const r = useTranslations("reportDashboard");
  const focus = periods[0];
  if (!focus) return null;
  const previous = periods[1] ?? null;
  const inTrend = periods.slice(0, TREND_PERIODS);
  const oldestFirst = [...inTrend].reverse();
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + t(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const range = formatDateRange(focus.startsOn, focus.endsOn);
  const periodHref = (id: string) => `/staff/payroll/${id}`;
  const focusHref = mode === "list" ? periodHref(focus.id) : null;
  const provisional = isProvisional(focus);

  const sparkLabel = (values: number[], text: (n: number) => string) => t("sparkSummary", { count: values.length, from: text(values[0]), to: text(values[values.length - 1]) });
  // Pay is a cost: neither a rise nor a fall is good or bad news by itself, so every chip is neutral grey.
  const delta = (current: number, prior: number, text: (n: number) => string): KpiDelta => {
    const x = changeText(periodChange(current, prior));
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign: x.kind === "up" ? "+" : "−", percent: number.format(x.percent) }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", { amount: text(x.change), percent: number.format(x.percent) }),
      tone: deltaTone(x.kind, null),
    };
  };
  const spark = (pick: (p: PeriodSummary) => number) => oldestFirst.map(pick);
  const totals = spark((p) => p.totalVnd);
  const counts = spark((p) => p.teacherCount);
  const drafts = spark((p) => p.draftVnd);
  const count = (n: number) => String(n);
  const change = previous ? focus.totalVnd - previous.totalVnd : null;
  const signed = (n: number, text: (v: number) => string) => (n > 0 ? "+" : n < 0 ? "−" : "") + text(Math.abs(n));

  const tiles = (
    <KpiRow testId="payroll-overview">
      <KpiTile
        testId="payroll-kpi-total"
        label={t("tiles.total")}
        value={short(focus.totalVnd)}
        valueFull={formatVnd(focus.totalVnd)}
        delta={previous ? delta(focus.totalVnd, previous.totalVnd, formatVnd) : undefined}
        spark={totals}
        sparkLabel={totals.length >= 2 ? sparkLabel(totals, short) : undefined}
        provisionalLabel={provisional ? r("provisional") : undefined}
        note={
          focus.unpricedLineCount > 0 ? (
            <span data-testid="payroll-kpi-unpriced">{t("unpricedNote", { count: focus.unpricedLineCount })}</span>
          ) : undefined
        }
        href={focus.totalVnd > 0 ? focusHref : null}
      />
      <KpiTile
        testId="payroll-kpi-teachers"
        label={t("tiles.teachers")}
        value={count(focus.teacherCount)}
        delta={previous ? delta(focus.teacherCount, previous.teacherCount, count) : undefined}
        spark={counts}
        sparkLabel={counts.length >= 2 ? sparkLabel(counts, count) : undefined}
        href={focus.teacherCount > 0 ? focusHref : null}
      />
      <KpiTile
        testId="payroll-kpi-draft"
        label={t("tiles.draft")}
        value={short(focus.draftVnd)}
        valueFull={formatVnd(focus.draftVnd)}
        delta={previous ? delta(focus.draftVnd, previous.draftVnd, formatVnd) : undefined}
        spark={drafts}
        sparkLabel={drafts.length >= 2 ? sparkLabel(drafts, short) : undefined}
        provisionalLabel={t("tiles.draftWord")}
        note={t("tiles.draftNote", { count: focus.draftPartCount })}
        href={focus.draftVnd > 0 ? focusHref : null}
      />
      <KpiTile
        testId="payroll-kpi-change"
        label={t("tiles.change")}
        value={change === null ? "–" : signed(change, short)}
        valueFull={change === null ? t("tiles.noPrevious") : signed(change, formatVnd)}
        delta={previous ? delta(focus.totalVnd, previous.totalVnd, formatVnd) : undefined}
        note={previous ? <span data-testid="payroll-previous-period">{t("tiles.changeNote", { period: formatDateRange(previous.startsOn, previous.endsOn) })}</span> : <span data-testid="payroll-previous-period">{t("tiles.noPrevious")}</span>}
      />
    </KpiRow>
  );

  // Trend: one solid series, the total per period, oldest first; a provisional period adds the light hatch, the dashed outline and its word.
  const series: ChartSeries[] = PAYROLL_SERIES.map((s) => ({ key: s.key, label: t(`series.${s.i18nKey}.label`), shortLabel: t(`series.${s.i18nKey}.short`), color: s.color, pattern: s.pattern }));
  const groups: ChartGroup[] = trendGroups(periods, PAYROLL_SERIES, TREND_PERIODS).map(({ period, group }) => {
    const label = formatDateRange(period.startsOn, period.endsOn);
    const provisionalPeriod = isProvisional(period);
    const name = t(provisionalPeriod ? "periodLabelProvisional" : "periodLabel", { period: label });
    return {
      key: period.id,
      label: t("periodShort", { period: label }),
      shortLabel: t("periodShort", { period: label }),
      note: provisionalPeriod ? r("provisional") : undefined,
      cells: PAYROLL_SERIES.map((s) => ({
        seriesKey: s.key,
        value: group.values[s.key],
        valueText: short(group.values[s.key]),
        provisional: provisionalPeriod,
        href: mode === "period" && period.id === focus.id ? null : periodHref(period.id),
        ariaLabel: t("cellLabel", { series: t(`series.${s.i18nKey}.label`), scope: name, amount: formatVnd(group.values[s.key]) }),
        testId: `payroll-bar-${s.key}-${period.id}`,
      })),
    };
  });

  // Branches: the total per branch, largest first with its share; a branch that holds a draft carries the light pattern and says so.
  const branchRows = branchComparisonRows(branches, focus.branches).map((b) => ({ ...b, totalVnd: b.approvedVnd + b.draftVnd }));
  // Spec section 5: a comparison of one row is left out.
  const showBranches = compareBranches && branchRows.length > 1;
  const rankedBranches = topRows(branchRows, TOP_ROWS);
  const branchItems: BarListItem[] = [
    ...rankedBranches.top.map((b) => {
      const percent = sharePercent(b.totalVnd, rankedBranches.totalVnd);
      return {
        key: b.branchId,
        label: b.branchName,
        value: b.totalVnd,
        valueText: percent === null ? short(b.totalVnd) : t("valueShare", { amount: short(b.totalVnd), percent }),
        pattern: b.draftVnd > 0 ? ("light" as const) : ("solid" as const),
        // The payroll list filters by month only, so a branch figure is plain text (never a link to another scope).
        href: null,
        ariaLabel: t(b.draftVnd > 0 ? "branches.labelProvisional" : "branches.label", { branch: b.branchName, amount: formatVnd(b.totalVnd), provisional: formatVnd(b.draftVnd) }),
        testId: `payroll-bar-branch-${b.branchId}`,
      };
    }),
    ...(rankedBranches.rest
      ? [{ key: "rest", label: t("branches.rest", { count: rankedBranches.rest.count }), value: rankedBranches.rest.totalVnd, valueText: short(rankedBranches.rest.totalVnd), href: null, ariaLabel: t("teachers.restLabel", { name: t("branches.rest", { count: rankedBranches.rest.count }), amount: formatVnd(rankedBranches.rest.totalVnd) }), testId: "payroll-bar-branch-rest" }]
      : []),
  ];

  // Teachers: the largest totals with their share of the period; every row opens that teacher's statement.
  const rankedTeachers = topRows(ranks, TOP_ROWS);
  const teacherItems: BarListItem[] = [
    ...rankedTeachers.top.map((x) => {
      const state = t(`rankState.${x.state}`);
      const percent = sharePercent(x.totalVnd, rankedTeachers.totalVnd);
      return {
        key: x.teacherId,
        label: t("rankName", { name: x.teacherName, state }),
        value: x.totalVnd,
        valueText: percent === null ? short(x.totalVnd) : t("valueShare", { amount: short(x.totalVnd), percent }),
        pattern: STATE_PATTERN[x.state],
        href: `${periodHref(focus.id)}/teachers/${x.teacherId}`,
        ariaLabel: t("rankLabel", { name: x.teacherName, amount: formatVnd(x.totalVnd), state }),
        testId: `payroll-rank-${x.teacherId}`,
      };
    }),
    ...(rankedTeachers.rest
      ? [{ key: "rest", label: t("teachers.rest", { count: rankedTeachers.rest.count }), value: rankedTeachers.rest.totalVnd, valueText: short(rankedTeachers.rest.totalVnd), href: moreTeachersHref, ariaLabel: t("teachers.restLabel", { name: t("teachers.rest", { count: rankedTeachers.rest.count }), amount: formatVnd(rankedTeachers.rest.totalVnd) }), testId: "payroll-rank-rest" }]
      : []),
  ];
  const showTeachers = teacherItems.length > 0;

  return (
    <div className="flex flex-col gap-3 lg:gap-4" data-testid="payroll-charts">
      {tiles}
      <DashboardPanel
        testId="payroll-trend"
        title={t("trend.title")}
        subtitle={t("trend.subtitle", { count: groups.length })}
        helpLabel={r("help")}
        help={
          <div className="flex flex-col gap-2">
            {help}
            <p>{t("trend.help")}</p>
          </div>
        }
        actions={
          <Link href={tableHref} className={SECTION_LINK}>
            {t("showTable")}
          </Link>
        }
      >
        <GroupedBars series={series} groups={groups} layout="columns-from-lg" caption={t("trend.caption")} testId="payroll-chart-trend" framed={false} />
      </DashboardPanel>
      {showBranches || showTeachers ? (
        <PanelGrid testId="payroll-panels">
          {showBranches ? (
            <DashboardPanel testId="payroll-branches" title={t("branches.title")} subtitle={t("panelSubtitle", { period: range })}>
              <BarList framed={false} items={branchItems} caption={t("branches.caption", { period: range })} testId="payroll-chart-branches" />
            </DashboardPanel>
          ) : null}
          {showTeachers ? (
            <DashboardPanel testId="payroll-teachers" title={t("teachers.title")} subtitle={t("panelSubtitle", { period: range })}>
              <BarList framed={false} items={teacherItems} caption={t("teachers.caption")} testId="payroll-chart-rank" />
            </DashboardPanel>
          ) : null}
        </PanelGrid>
      ) : null}
    </div>
  );
}

/** The folded detail table of the page (the text alternative of the charts): `open` follows `?table=1`; children are the tables. */
export function FoldedData({ open, label, children }: { open: boolean; label: string; children: ReactNode }) {
  return (
    <details id="payroll-data" className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" open={open} data-testid="payroll-data">
      <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{label}</summary>
      <div className="flex flex-col gap-6 pt-2">{children}</div>
    </details>
  );
}
