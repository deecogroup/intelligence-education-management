import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { DashboardPanel } from "@/components/charts/dashboard-panel";
import { periodChange } from "@/components/charts/figures";
import { KpiRow, KpiTile } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { chartMonthCount } from "@/features/commission/period";
import { OWN_SERIES } from "@/features/commission/series";
import { ownMonthlyFigures, splitPeriod, statementsHref, type CommissionTrend, type OwnMonthFigures, type TrendView } from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { useKpiText } from "./overview-parts";

// A salesperson's own commission as an analytics dashboard (issue #389): approved statements, what the lines add up to
// (provisional while the month is open), the base the commission is worked out on, and the count of approved statements,
// each with the change against the previous period and a sparkline; a trend line of approved statements per month with
// the running total of the unfinished month as one provisional point. Nothing of a draft statement and nothing of
// anyone else: the trend read is narrowed to the person's own rows and approved statements before it gets here.
export function OwnBody({ trend, view, tables }: { trend: CommissionTrend; view: TrendView; tables: ReactNode }) {
  const t = useTranslations("commission");
  const r = useTranslations("reportDashboard");
  const { short, delta, sparkLabel } = useKpiText();
  const monthText = (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
  const all = ownMonthlyFigures(trend);
  const chart = all.slice(all.length - chartMonthCount(view.count));
  const { current, previous } = splitPeriod(all, view.count);
  const add = (list: OwnMonthFigures[], f: (m: OwnMonthFigures) => number) => list.reduce((n, m) => n + f(m), 0);
  const statements = statementsHref({ month: view.month, months: view.count });
  const open = current.some((f) => f.month === view.currentMonth);
  const countText = (n: number) => n.toLocaleString("vi-VN");
  const countFull = (n: number) => t("charts.statementCount", { count: n });
  const [approvedSeries, runningSeries] = OWN_SERIES;

  const money = (key: string, label: string, value: number, prev: number, series: (f: OwnMonthFigures) => number, href: string | null, extra: { provisional?: boolean; moreIsBetter?: boolean | null } = {}) => {
    const spark = chart.map(series);
    return (
      <KpiTile
        key={key}
        testId={`cm-kpi-${key}`}
        label={label}
        value={short(value)}
        valueFull={formatVnd(value)}
        delta={delta(periodChange(value, prev), extra.moreIsBetter ?? true)}
        spark={spark}
        sparkLabel={sparkLabel(spark)}
        provisionalLabel={extra.provisional ? r("provisional") : undefined}
        href={value > 0 ? href : null}
      />
    );
  };
  const countSpark = chart.map((f) => f.statementCount);

  const series: TrendLineSeries[] = [approvedSeries, ...(open ? [runningSeries] : [])].map((s, i) => ({ key: s.key, label: t(`series.${s.key}.label`), color: s.color, line: s.line, marker: s.marker, area: i === 0 }));
  const groups: TrendLineGroup[] = chart.map((f, i) => {
    const isOpen = f.month === view.currentMonth;
    const note = isOpen ? t("charts.currentMonthOpen") : undefined;
    const label = (key: string, v: number) => t("charts.pointLabel", { series: t(`series.${key}.label`), amount: formatVnd(v) });
    return {
      key: f.month,
      shortLabel: t(i === 0 || f.month.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(f.month.slice(5)), year: f.month.slice(2, 4) }),
      current: isOpen,
      note,
      href: f.approvedStatementVnd > 0 ? statementsHref({ month: f.month, months: view.count }) : null,
      ariaLabel: `${monthText(f.month)}: ${[label(approvedSeries.key, f.approvedStatementVnd), ...(isOpen && open ? [label(runningSeries.key, f.runningVnd)] : [])].join("; ")}${note ? `. ${note}` : ""}`,
      testId: `cm-month-${f.month}`,
      points: [
        { seriesKey: approvedSeries.key, value: f.approvedStatementVnd, valueText: short(f.approvedStatementVnd) },
        ...(isOpen && open ? [{ seriesKey: runningSeries.key, value: f.runningVnd, valueText: short(f.runningVnd), provisional: true }] : []),
      ],
    };
  });
  const hasTrend = chart.some((f) => f.approvedStatementVnd !== 0 || (f.month === view.currentMonth && f.runningVnd !== 0));
  const period = t("trend.range", { from: `${current[0].month.slice(5)}/${current[0].month.slice(0, 4)}`, to: `${view.month.slice(5)}/${view.month.slice(0, 4)}` });

  return (
    <>
      <KpiRow testId="commission-totals">
        {money("approved", t("tiles.approved"), add(current, (f) => f.approvedStatementVnd), add(previous, (f) => f.approvedStatementVnd), (f) => f.approvedStatementVnd, statements)}
        {money("earned", t("tiles.mineEarned"), add(current, (f) => f.runningVnd), add(previous, (f) => f.runningVnd), (f) => f.runningVnd, null, { provisional: open, moreIsBetter: true })}
        {money("base", t("tiles.base"), add(current, (f) => f.baseVnd), add(previous, (f) => f.baseVnd), (f) => f.baseVnd, null)}
        <KpiTile
          testId="cm-kpi-statements"
          label={t("tiles.statementsMine")}
          value={countText(add(current, (f) => f.statementCount))}
          valueFull={countFull(add(current, (f) => f.statementCount))}
          delta={delta(periodChange(add(current, (f) => f.statementCount), add(previous, (f) => f.statementCount)), null, countFull)}
          spark={countSpark}
          sparkLabel={sparkLabel(countSpark, countText)}
          href={add(current, (f) => f.statementCount) > 0 ? statements : null}
        />
      </KpiRow>

      {hasTrend ? (
        <DashboardPanel
          testId="cm-trend"
          title={t("trend.titleMine")}
          subtitle={period}
          helpLabel={r("help")}
          help={
            <div className="flex flex-col gap-2">
              <p>{t("introMine")}</p>
              <p>{t("trend.hintMine")}</p>
            </div>
          }
        >
          <TrendLine series={series} groups={groups} axisText={short} caption={t("trend.captionMine")} testId="cm-chart-trend" />
        </DashboardPanel>
      ) : null}

      <details id="cm-data" className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="cm-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{r("showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
