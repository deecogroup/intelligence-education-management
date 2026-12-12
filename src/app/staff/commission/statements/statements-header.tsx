import { useTranslations } from "next-intl";
import { DashboardPanel } from "@/components/charts/dashboard-panel";
import { periodChange } from "@/components/charts/figures";
import { KpiRow, KpiTile } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { chartMonthCount } from "@/features/commission/period";
import { TEAM_SERIES } from "@/features/commission/series";
import { monthlyFigures, overviewHref, splitPeriod, statementsHref, sumFigures, type CommissionTrend, type MonthFigures, type TrendView } from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { DataTable, Folded, TABLE_CELL as CELL, useKpiText } from "../overview-parts";

// The header of the statements list (issues #325, #389, docs/design/report-dashboards.md): tiles for the period (approved
// statements, drafts, commission not on a statement yet, statement count) with the change against the previous period
// and a sparkline, and a trend line of statement totals per month (the draft line is the provisional marker). The list
// below and each statement's actions are unchanged and show the last month of the period. A salesperson gets their own
// approved totals only: no draft and no not-yet-filed figure (their trend read has neither).
const num = (n: number) => n.toLocaleString("vi-VN");
const [APPROVED, DRAFT] = TEAM_SERIES;

export function StatementsHeader({ trend, view, showDraft, listHref }: { trend: CommissionTrend; view: TrendView; showDraft: boolean; listHref: string }) {
  const t = useTranslations("commissionStatements");
  const tc = useTranslations("commission");
  const r = useTranslations("reportDashboard");
  const { short, delta, sparkLabel } = useKpiText();
  const all = monthlyFigures(trend);
  const chart = all.slice(all.length - chartMonthCount(view.count));
  const { current, previous } = splitPeriod(all, view.count);
  const cur = sumFigures(current);
  const prev = sumFigures(previous);
  const monthText = (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
  const count = (f: Pick<MonthFigures, "statementApprovedCount" | "statementDraftCount">) => f.statementApprovedCount + (showDraft ? f.statementDraftCount : 0);
  const countFull = (n: number) => tc("charts.statementCount", { count: n });
  const overview = overviewHref({ month: view.month, months: view.count, branchId: view.branchId });

  const money = (key: string, label: string, value: number, previousValue: number, series: (f: MonthFigures) => number, href: string | null, moreIsBetter: boolean | null, provisional = false) => {
    const spark = chart.map(series);
    return (
      <KpiTile
        key={key}
        testId={`st-kpi-${key}`}
        label={label}
        value={short(value)}
        valueFull={formatVnd(value)}
        delta={delta(periodChange(value, previousValue), moreIsBetter)}
        spark={spark}
        sparkLabel={sparkLabel(spark)}
        provisionalLabel={provisional && value !== 0 ? r("provisional") : undefined}
        href={value > 0 ? href : null}
      />
    );
  };
  const countSpark = chart.map(count);

  const shown = showDraft ? [APPROVED, DRAFT] : [APPROVED];
  const value = (key: string, f: MonthFigures) => (key === "approved" ? f.statementApprovedVnd : f.statementDraftVnd);
  const series: TrendLineSeries[] = shown.map((s, i) => ({ key: s.key, label: t(`header.series.${s.key as "approved"}`), color: s.color, line: s.line, marker: s.marker, area: i === 0 }));
  const groups: TrendLineGroup[] = chart.map((f, i) => {
    const open = f.month === view.currentMonth;
    const note = open ? tc("charts.currentMonthOpen") : undefined;
    return {
      key: f.month,
      shortLabel: tc(i === 0 || f.month.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(f.month.slice(5)), year: f.month.slice(2, 4) }),
      current: open,
      note,
      href: f.month === view.month || (f.statementApprovedVnd <= 0 && (!showDraft || f.statementDraftVnd <= 0)) ? null : statementsHref({ month: f.month, months: view.count, branchId: view.branchId }),
      ariaLabel: `${monthText(f.month)}: ${shown.map((s) => t("header.pointLabel", { series: t(`header.series.${s.key as "approved"}`), amount: formatVnd(value(s.key, f)) })).join("; ")}${note ? `. ${note}` : ""}`,
      testId: `st-month-${f.month}`,
      points: shown.map((s) => ({ seriesKey: s.key, value: value(s.key, f), valueText: short(value(s.key, f)), provisional: s.provisional })),
    };
  });
  const hasTrend = chart.some((f) => f.statementApprovedVnd !== 0 || (showDraft && f.statementDraftVnd !== 0));
  const period = tc("trend.range", { from: `${current[0].month.slice(5)}/${current[0].month.slice(0, 4)}`, to: `${view.month.slice(5)}/${view.month.slice(0, 4)}` });

  return (
    <>
      <KpiRow testId="st-header">
        {money("approved", t("header.approved"), cur.statementApprovedVnd, prev.statementApprovedVnd, (f) => f.statementApprovedVnd, listHref, true)}
        {showDraft ? money("draft", t("header.draft"), cur.statementDraftVnd, prev.statementDraftVnd, (f) => f.statementDraftVnd, listHref, null, true) : null}
        {showDraft ? money("unfiled", tc("tiles.unfiled"), cur.unfiledVnd, prev.unfiledVnd, (f) => f.unfiledVnd, overview, null, true) : null}
        <KpiTile
          testId="st-kpi-count"
          label={t("header.count")}
          value={num(count(cur))}
          valueFull={countFull(count(cur))}
          delta={delta(periodChange(count(cur), count(prev)), null, countFull)}
          spark={countSpark}
          sparkLabel={sparkLabel(countSpark, num)}
          href={count(cur) > 0 ? listHref : null}
        />
      </KpiRow>
      {hasTrend ? (
        <DashboardPanel
          testId="st-trend"
          title={t("header.trendTitle")}
          subtitle={period}
          helpLabel={r("help")}
          help={
            <div className="flex flex-col gap-2">
              <p>{t(showDraft ? "intro" : "introMine")}</p>
              <p>{t("header.trendHint")}</p>
              {showDraft ? <p>{t("header.provisionalNote")}</p> : null}
            </div>
          }
          actions={
            <a href="#st-data" className="inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">
              {r("showTable")}
            </a>
          }
        >
          <TrendLine series={series} groups={groups} axisText={short} caption={t(showDraft ? "header.trendCaption" : "header.trendCaptionMine")} testId="st-chart-trend" />
        </DashboardPanel>
      ) : null}
      <Folded id="st-data" testId="st-data">
        <DataTable caption={t("header.tableMonthly")} head={[t("header.tableMonth"), t("header.tableApproved"), ...(showDraft ? [t("header.tableDraft")] : []), t("header.tableCount")]} testId="st-table-monthly">
          {chart.map((f) => (
            <tr key={f.month} data-testid={`st-table-month-${f.month}`}>
              <th scope="row" className={`${CELL} font-normal`}>
                {monthText(f.month)}
              </th>
              <td className={CELL}>{formatVnd(f.statementApprovedVnd)}</td>
              {showDraft ? <td className={CELL}>{formatVnd(f.statementDraftVnd)}</td> : null}
              <td className={CELL}>{num(f.statementApprovedCount)}</td>
            </tr>
          ))}
        </DataTable>
      </Folded>
    </>
  );
}
