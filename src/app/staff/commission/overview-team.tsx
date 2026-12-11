import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { periodChange } from "@/components/charts/figures";
import { KpiRow, KpiTile } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { chartMonthCount } from "@/features/commission/period";
import type { CommissionSummaryRow } from "@/features/commission/service";
import { TEAM_CHART_SERIES } from "@/features/commission/series";
import {
  branchFigures,
  branchRowHref,
  hasProvisional,
  monthHref,
  monthlyFigures,
  personFigures,
  personLinesHref,
  splitPeriod,
  statementsHref,
  sumFigures,
  type CommissionTrend,
  type TrendView,
} from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { useKpiText } from "./overview-parts";

// The commission overview for owner, accountant and branch managers as an analytics dashboard (issue #389,
// docs/design/report-dashboards.md): tiles with the change against the previous period and a sparkline (approved,
// draft, not yet on a statement, statement count), a trend line of approved, draft and not-yet-filed commission per
// month (the two provisional lines are dashed and dotted with their own markers), panels per salesperson and per branch. Every figure reads the same trend and summary rows
// as the folded tables, so they cannot differ. Server components, no client state. Money is compact on tiles and axes,
// full in every accessible name and in the tables.
type Props = {
  rows: CommissionSummaryRow[];
  trend: CommissionTrend;
  view: TrendView;
  /** Branches to compare (more than one in view, none picked): id and name; empty hides the panel. */
  compare: { id: string; name: string }[];
  /** The rows carry their branch name (more than one branch in view). */
  showBranchOnRank: boolean;
  /** The folded tables, rendered by the page. */
  tables: ReactNode;
};

const SECTION_LINK = "inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8";

export function TeamBody({ rows, trend, view, compare, showBranchOnRank, tables }: Props) {
  const t = useTranslations("commission");
  const r = useTranslations("reportDashboard");
  const { short, delta, sparkLabel } = useKpiText();
  const monthText = (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
  const all = monthlyFigures(trend);
  const chart = all.slice(all.length - chartMonthCount(view.count));
  const { current, previous } = splitPeriod(all, view.count);
  const cur = sumFigures(current);
  const prev = sumFigures(previous);
  const months = current.map((f) => f.month);
  const statements = statementsHref({ month: view.month, months: view.count, branchId: view.branchId });
  const statementCount = (f: { statementApprovedCount: number; statementDraftCount: number }) => f.statementApprovedCount + f.statementDraftCount;
  const countText = (n: number) => n.toLocaleString("vi-VN");
  const provisional = r("provisional");

  const tile = (key: "approved" | "draft" | "unfiled", value: number, previousValue: number, series: (f: (typeof chart)[number]) => number, href: string | null, moreIsBetter: boolean | null) => {
    const spark = chart.map(series);
    return (
      <KpiTile
        key={key}
        testId={`cm-kpi-${key}`}
        label={t(`tiles.${key}`)}
        value={short(value)}
        valueFull={formatVnd(value)}
        delta={delta(periodChange(value, previousValue), moreIsBetter)}
        spark={spark}
        sparkLabel={sparkLabel(spark)}
        provisionalLabel={key !== "approved" && value !== 0 ? provisional : undefined}
        href={value > 0 ? href : null}
      />
    );
  };
  const countSpark = chart.map(statementCount);

  // Trend: approved, draft and not-yet-filed per month. The provisional series have hollow markers, a dashed or dotted line and the word in the legend.
  const trendSeries: TrendLineSeries[] = TEAM_CHART_SERIES.map((s, i) => ({ key: s.key, label: t(`series.${s.key}.label`), color: s.color, line: s.line, marker: s.marker, area: i === 0 }));
  const trendGroups: TrendLineGroup[] = chart.map((f, i) => {
    const open = f.month === view.currentMonth;
    const note = open ? t("charts.currentMonthOpen") : undefined;
    const values = { approved: f.approvedVnd, draft: f.draftVnd, unfiled: f.unfiledVnd };
    const parts = TEAM_CHART_SERIES.map((s) => t("charts.pointLabel", { series: t(`series.${s.key}.label`), amount: formatVnd(values[s.key as keyof typeof values]) }));
    return {
      key: f.month,
      shortLabel: t(i === 0 || f.month.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(f.month.slice(5)), year: f.month.slice(2, 4) }),
      current: open,
      note,
      href: monthHref(f.month, f, view),
      ariaLabel: `${monthText(f.month)}: ${parts.join("; ")}${note ? `. ${note}` : ""}`,
      testId: `cm-month-${f.month}`,
      points: TEAM_CHART_SERIES.map((s) => {
        const v = values[s.key as keyof typeof values];
        return { seriesKey: s.key, value: v, valueText: short(v), provisional: s.provisional };
      }),
    };
  });
  const hasTrend = chart.some((f) => f.approvedVnd !== 0 || f.draftVnd !== 0 || f.unfiledVnd !== 0);

  // Panels over the period: per salesperson (the summary rows of the whole period) and per branch.
  const sorted = [...rows].sort((a, b) => b.amountVnd - a.amountVnd || a.salesName.localeCompare(b.salesName, "vi") || a.branchName.localeCompare(b.branchName, "vi"));
  const personItems: BarListItem[] = sorted.map((row, i) => {
    const f = personFigures(trend, months, row.branchId, row.salesUserId);
    const prov = hasProvisional(f);
    const href = personLinesHref({ month: view.month, months: view.count, branchId: view.branchId, salesUserId: row.salesUserId, amount: row.amountVnd });
    const name = showBranchOnRank ? t("rank.rowName", { name: row.salesName, branch: row.branchName }) : row.salesName;
    return {
      key: String(i),
      label: name,
      value: row.amountVnd,
      valueText: prov ? `${short(row.amountVnd)} · ${provisional}` : short(row.amountVnd),
      pattern: prov ? "diagonal" : "solid",
      href,
      ariaLabel: [t("rank.label", { name, amount: formatVnd(row.amountVnd) }), prov ? t("rank.provisionalNote") : "", href ? t("rank.open") : ""].filter(Boolean).join(" "),
      testId: `cm-rank-row-${i}`,
    };
  });
  const branches = compare.length > 1 ? branchFigures(trend, months, compare.map((b) => b.id)) : [];
  const branchItems: BarListItem[] = branches
    .map((b, i) => ({ b, name: compare[i].name }))
    .sort((x, y) => y.b.totalVnd - x.b.totalVnd)
    .map(({ b, name }, i) => {
      const prov = hasProvisional(b);
      const href = branchRowHref(b.branchId, b.totalVnd, view);
      return {
        key: String(i),
        label: name,
        value: b.totalVnd,
        valueText: prov ? `${short(b.totalVnd)} · ${provisional}` : short(b.totalVnd),
        pattern: prov ? "diagonal" : "solid",
        href,
        ariaLabel: [t("compare.label", { name, amount: formatVnd(b.totalVnd) }), prov ? t("rank.provisionalNote") : "", href ? t("compare.open") : ""].filter(Boolean).join(" "),
        testId: `cm-branch-row-${i}`,
      };
    });
  const period = t("trend.range", { from: `${months[0].slice(5)}/${months[0].slice(0, 4)}`, to: `${view.month.slice(5)}/${view.month.slice(0, 4)}` });

  return (
    <>
      <KpiRow testId="commission-totals">
        {tile("approved", cur.approvedVnd, prev.approvedVnd, (f) => f.approvedVnd, statements, true)}
        {tile("draft", cur.draftVnd, prev.draftVnd, (f) => f.draftVnd, statements, null)}
        {tile("unfiled", cur.unfiledVnd, prev.unfiledVnd, (f) => f.unfiledVnd, null, null)}
        <KpiTile
          testId="cm-kpi-statements"
          label={t("tiles.statements")}
          value={countText(statementCount(cur))}
          valueFull={t("charts.statementCount", { count: statementCount(cur) })}
          delta={delta(periodChange(statementCount(cur), statementCount(prev)), null, (n) => t("charts.statementCount", { count: n }))}
          spark={countSpark}
          sparkLabel={sparkLabel(countSpark, countText)}
          href={statementCount(cur) > 0 ? statements : null}
        />
      </KpiRow>

      {hasTrend ? (
        <DashboardPanel
          testId="cm-trend"
          title={t("trend.title")}
          subtitle={period}
          helpLabel={r("help")}
          help={
            <div className="flex flex-col gap-2">
              <p>{t("introTeam")}</p>
              <p>{t("trend.hint")}</p>
              <p>{t("overview.provisionalNote")}</p>
            </div>
          }
          actions={
            <a href="#cm-data" className={SECTION_LINK}>
              {r("showTable")}
            </a>
          }
        >
          <TrendLine series={trendSeries} groups={trendGroups} axisText={short} caption={t("trend.caption")} testId="cm-chart-trend" />
        </DashboardPanel>
      ) : null}

      {personItems.length > 0 || branchItems.length > 0 ? (
        <PanelGrid>
          {personItems.length > 0 ? (
            <DashboardPanel testId="cm-rank" title={t("rank.title")} subtitle={period} helpLabel={r("help")} help={<p>{t("rank.hint")}</p>}>
              <BarList framed={false} items={personItems} caption={t("rank.caption", { period })} testId="cm-chart-rank" />
            </DashboardPanel>
          ) : null}
          {branchItems.length > 0 ? (
            <DashboardPanel testId="cm-compare" title={t("compare.title")} subtitle={period} helpLabel={r("help")} help={<p>{t("compare.hint")}</p>}>
              <BarList framed={false} items={branchItems} caption={t("compare.caption", { period })} testId="cm-chart-branches" />
            </DashboardPanel>
          ) : null}
        </PanelGrid>
      ) : null}

      <details id="cm-data" className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="cm-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{r("showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
