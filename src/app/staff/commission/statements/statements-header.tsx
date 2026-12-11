import { useTranslations } from "next-intl";
import { GroupedBars, ProvisionalSwatch, SeriesSwatch, type ChartGroup } from "@/components/charts/grouped-bars";
import { periodChange } from "@/components/charts/figures";
import type { CommissionStatementSummary } from "@/features/commission-statements/service";
import { monthlyFigures, statementsHref, type CommissionTrend } from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { DataTable, FigureCard, Folded, TABLE_CELL as CELL, useShortVnd } from "../overview-parts";

// The header of the statements list (issue #325, docs/specs/reports.md section 1): the month's totals by status
// (draft apart from approved, the draft marked as provisional) and the trend of approved totals per month. The list
// below and each statement's actions are unchanged. A salesperson gets their own approved totals only: no draft card.
const num = (n: number) => n.toLocaleString("vi-VN");

export function StatementsHeader({ month, currentMonth, statements, trend, branchId, showDraft }: { month: string; currentMonth: string; statements: CommissionStatementSummary[]; trend: CommissionTrend; branchId: string | null; showDraft: boolean }) {
  const t = useTranslations("commissionStatements");
  const tc = useTranslations("commission");
  const short = useShortVnd();
  const figures = monthlyFigures(trend);
  const prev = figures[figures.length - 2];
  const sumOf = (status: "draft" | "approved") => {
    const rows = statements.filter((s) => s.status === status);
    return { count: rows.length, totalVnd: rows.reduce((n, s) => n + s.totalVnd, 0) };
  };
  const approved = sumOf("approved");
  const draft = sumOf("draft");
  const monthText = (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
  const groups: ChartGroup[] = figures.map((f, i) => {
    const scope = monthText(f.month);
    const value = f.statementApprovedVnd;
    return {
      key: f.month,
      label: scope,
      shortLabel: t(i === 0 || f.month.endsWith("-01") ? "header.monthTinyYear" : "header.monthTiny", { month: Number(f.month.slice(5)), year: f.month.slice(2, 4) }),
      note: f.month === currentMonth ? tc("charts.currentMonthOpen") : undefined,
      cells: [
        {
          seriesKey: "approved",
          value,
          valueText: short(value),
          href: f.month === month || value <= 0 ? null : statementsHref({ month: f.month, branchId }),
          ariaLabel: t("header.cellLabel", { scope, value: formatVnd(value) }),
          testId: `st-bar-approved-${f.month}`,
        },
      ],
    };
  });
  const hasTrend = figures.some((f) => f.statementApprovedVnd !== 0);
  return (
    <section aria-label={t("header.label")} className="flex flex-col gap-4" data-testid="st-header">
      <h2 className="text-lg font-semibold">{t("header.label")}</h2>
      <div className="grid grid-cols-2 gap-3 lg:max-w-2xl">
        <FigureCard
          title={t("header.approved")}
          value={formatVnd(approved.totalVnd)}
          valueTestId="st-card-approved-value"
          change={periodChange(approved.totalVnd, prev?.statementApprovedVnd ?? 0)}
          changeShort={short}
          changeFull={formatVnd}
          testId="st-card-approved"
          details={<div className="text-xs text-muted-foreground">{t("header.statementCount", { count: approved.count })}</div>}
        />
        {showDraft ? (
          <FigureCard
            title={t("header.draft")}
            value={formatVnd(draft.totalVnd)}
            valueTestId="st-card-draft-value"
            testId="st-card-draft"
            details={
              <>
                <div className="text-xs text-muted-foreground">{t("header.statementCount", { count: draft.count })}</div>
                {draft.count > 0 ? (
                  <div className="inline-flex items-center gap-2 text-xs">
                    <ProvisionalSwatch />
                    <span>{tc("charts.provisional")}</span>
                  </div>
                ) : null}
              </>
            }
          />
        ) : null}
      </div>
      {showDraft && draft.count > 0 ? <p className="text-xs text-muted-foreground">{t("header.provisionalNote")}</p> : null}
      {hasTrend ? (
        <div className="flex min-w-0 flex-col gap-2" data-testid="st-trend">
          <h3 className="text-base font-semibold">{t("header.trendTitle", { month: month.slice(5), year: month.slice(0, 4) })}</h3>
          <ul aria-label={tc("charts.legendLabel")} className="flex flex-wrap gap-2">
            <li className="inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8">
              <SeriesSwatch color="chart-1" pattern="solid" />
              <span className="text-sm">{t("header.approved")}</span>
            </li>
          </ul>
          <GroupedBars series={[{ key: "approved", label: t("header.approved"), shortLabel: t("header.approved"), color: "chart-1", pattern: "solid" }]} groups={groups} layout="columns-from-lg" caption={t("header.trendCaption")} testId="st-chart-trend" />
          <p className="text-xs text-muted-foreground">{t("header.trendHint")}</p>
        </div>
      ) : null}
      <Folded id="st-data" testId="st-data">
        <DataTable caption={t("header.tableMonthly")} head={[t("header.tableMonth"), t("header.tableApproved"), t("header.tableCount")]} testId="st-table-monthly">
          {figures.map((f) => (
            <tr key={f.month} data-testid={`st-table-month-${f.month}`}>
              <th scope="row" className={`${CELL} font-normal`}>
                {monthText(f.month)}
              </th>
              <td className={CELL}>{formatVnd(f.statementApprovedVnd)}</td>
              <td className={CELL}>{num(f.statementApprovedCount)}</td>
            </tr>
          ))}
        </DataTable>
      </Folded>
    </section>
  );
}
