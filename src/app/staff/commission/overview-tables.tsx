import { useTranslations } from "next-intl";
import type { CommissionSummaryRow } from "@/features/commission/service";
import { personFigures, type BranchFigures, type CommissionTrend, type MonthFigures, type OwnMonthFigures } from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { DataTable, TABLE_CELL as CELL } from "./overview-parts";

// The folded tables of the commission overview (issue #325, reports.md section 9): the text alternative of the charts,
// with every figure in full (to the dong). Draft and not-yet-filed columns say "tạm tính" in their heading.

function MonthCell({ month, open }: { month: string; open: boolean }) {
  const t = useTranslations("commission");
  return (
    <th scope="row" className={`${CELL} font-normal`}>
      {t("monthOption", { month: month.slice(5), year: month.slice(0, 4) })}
      {open ? <span className="block text-xs text-muted-foreground">{t("charts.currentMonthOpen")}</span> : null}
    </th>
  );
}

export function MonthlyTable({ figures, currentMonth }: { figures: MonthFigures[]; currentMonth: string }) {
  const t = useTranslations("commission");
  return (
    <DataTable
      caption={t("table.monthly")}
      head={[t("table.month"), t("series.approved.label"), t("series.draft.label"), t("series.unfiled.label"), t("table.total"), t("table.base"), t("table.tierApproved"), t("table.tierDraft")]}
      testId="cm-table-monthly"
    >
      {figures.map((f) => (
        <tr key={f.month} data-testid={`cm-table-month-${f.month}`}>
          <MonthCell month={f.month} open={f.month === currentMonth} />
          <td className={CELL}>{formatVnd(f.approvedVnd)}</td>
          <td className={CELL}>{formatVnd(f.draftVnd)}</td>
          <td className={CELL}>{formatVnd(f.unfiledVnd)}</td>
          <td className={`${CELL} font-medium`}>{formatVnd(f.totalVnd)}</td>
          <td className={CELL}>{formatVnd(f.baseVnd)}</td>
          <td className={CELL}>{formatVnd(f.tierApprovedVnd)}</td>
          <td className={CELL}>{formatVnd(f.tierDraftVnd)}</td>
        </tr>
      ))}
    </DataTable>
  );
}

export function PersonTable({ rows, trend, months }: { rows: CommissionSummaryRow[]; trend: CommissionTrend; months: string[] }) {
  const t = useTranslations("commission");
  return (
    <DataTable
      caption={t("table.persons")}
      head={[t("columns.sales"), t("columns.branch"), t("series.approved.label"), t("series.draft.label"), t("series.unfiled.label"), t("table.total")]}
      testId="cm-table-persons"
    >
      {rows.map((r, i) => {
        const f = personFigures(trend, months, r.branchId, r.salesUserId);
        return (
          <tr key={i} data-testid="cm-table-person-row">
            <th scope="row" className={`${CELL} font-medium`}>
              {r.salesName}
            </th>
            <td className={CELL}>{r.branchName}</td>
            <td className={CELL}>{formatVnd(f.approvedVnd)}</td>
            <td className={CELL}>{formatVnd(f.draftVnd)}</td>
            <td className={CELL}>{formatVnd(f.unfiledVnd)}</td>
            <td className={`${CELL} font-medium`}>{formatVnd(r.amountVnd)}</td>
          </tr>
        );
      })}
    </DataTable>
  );
}

export function BranchTable({ branches }: { branches: (BranchFigures & { name: string })[] }) {
  const t = useTranslations("commission");
  return (
    <DataTable
      caption={t("table.branches")}
      head={[t("columns.branch"), t("series.approved.label"), t("series.draft.label"), t("series.unfiled.label"), t("table.total")]}
      testId="cm-table-branches"
    >
      {branches.map((b, i) => (
        <tr key={i} data-testid="cm-table-branch-row">
          <th scope="row" className={`${CELL} font-normal`}>
            {b.name}
          </th>
          <td className={CELL}>{formatVnd(b.approvedVnd)}</td>
          <td className={CELL}>{formatVnd(b.draftVnd)}</td>
          <td className={CELL}>{formatVnd(b.unfiledVnd)}</td>
          <td className={`${CELL} font-medium`}>{formatVnd(b.totalVnd)}</td>
        </tr>
      ))}
    </DataTable>
  );
}

/** A salesperson's own months: their approved statements, and the running total (provisional) for the unfinished month only. */
export function OwnMonthlyTable({ figures, currentMonth }: { figures: OwnMonthFigures[]; currentMonth: string }) {
  const t = useTranslations("commission");
  return (
    <DataTable caption={t("table.monthlyMine")} head={[t("table.month"), t("table.approvedMine"), t("table.runningMine")]} testId="cm-table-monthly">
      {figures.map((f) => {
        const open = f.month === currentMonth;
        return (
          <tr key={f.month} data-testid={`cm-table-month-${f.month}`}>
            <MonthCell month={f.month} open={open} />
            <td className={CELL}>{formatVnd(f.approvedStatementVnd)}</td>
            <td className={CELL}>{open ? formatVnd(f.runningVnd) : t("none")}</td>
          </tr>
        );
      })}
    </DataTable>
  );
}
