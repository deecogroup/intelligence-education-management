// The Excel file of the pay and commission report (issue #170): one sheet per section the user may
// see ("Lương giáo viên" always, "Hoa hồng" only when `commission` is present). VND as numbers,
// provisional amounts in their own columns. Pure.
import type { XlsxCell, XlsxSheet } from "@/lib/xlsx/write";
import type { CommissionCell, PayCell } from "./pay-commission-model";

type Report = {
  from: string;
  to: string;
  months: string[];
  branches: { id: string; name: string }[];
  pay: { rows: ({ branchId: string; month: string } & PayCell)[]; byMonth: Record<string, PayCell>; total: PayCell };
  commission: { rows: ({ branchId: string; month: string } & CommissionCell)[]; byMonth: Record<string, CommissionCell>; total: CommissionCell } | null;
};

export type PayCommissionExportLabels = {
  sheets: { pay: string; commission: string };
  /** Title line, e.g. "Từ tháng 01/2026 đến tháng 06/2026". */
  period: (from: string, to: string) => string;
  note: string;
  totals: string;
  monthTotal: (month: string) => string;
  month: (m: string) => string;
  columns: Record<
    | "month" | "branch" | "approvedAmount" | "approvedStatements" | "approvedTeachers" | "approvedSales" | "provisionalDraft" | "draftStatements" | "draftTeachers"
    | "unpricedLines" | "provisionalUnfiled" | "unfiledLines" | "provisionalTotal",
    string
  >;
};

/** `luong-hoa-hong-<from>_<to>-<today>.xlsx` (no names). */
export const payCommissionFileName = (from: string, to: string, today: string) => `luong-hoa-hong-${from}_${to}-${today}.xlsx`;

export function payCommissionSheets(r: Report, l: PayCommissionExportLabels): XlsxSheet[] {
  const c = l.columns;
  const vnd = (n: number): XlsxCell => ({ vnd: n });
  const name = new Map(r.branches.map((b) => [b.id, b.name]));
  const multi = r.branches.length > 1;

  const payFigures = (f: PayCell, counts: boolean): XlsxCell[] => [
    vnd(f.approvedVnd), f.approvedStatementCount, counts ? f.approvedTeacherCount : null,
    vnd(f.draftVnd), f.draftStatementCount, counts ? f.draftTeacherCount : null, f.unpricedLineCount,
  ];
  const pay: XlsxCell[][] = [
    [l.period(r.from, r.to)],
    [l.note],
    [c.month, c.branch, c.approvedAmount, c.approvedStatements, c.approvedTeachers, c.provisionalDraft, c.draftStatements, c.draftTeachers, c.unpricedLines],
  ];
  for (const month of r.months) {
    for (const x of r.pay.rows.filter((row) => row.month === month)) pay.push([l.month(month), name.get(x.branchId) ?? "", ...payFigures(x, true)]);
    if (multi) pay.push([l.monthTotal(month), null, ...payFigures(r.pay.byMonth[month], false)]);
  }
  pay.push([l.totals, null, ...payFigures(r.pay.total, false)]);
  const sheets: XlsxSheet[] = [{ name: l.sheets.pay, rows: pay, widths: [16, 22, 18, 14, 14, 18, 14, 14, 16] }];

  if (r.commission) {
    const com = r.commission;
    const figures = (f: CommissionCell, counts: boolean): XlsxCell[] => [
      vnd(f.approvedVnd), f.approvedStatementCount, counts ? f.approvedSalesCount : null,
      vnd(f.draftVnd), f.draftStatementCount, vnd(f.unfiledVnd), f.unfiledLineCount, vnd(f.provisionalVnd),
    ];
    const rows: XlsxCell[][] = [
      [l.period(r.from, r.to)],
      [l.note],
      [c.month, c.branch, c.approvedAmount, c.approvedStatements, c.approvedSales, c.provisionalDraft, c.draftStatements, c.provisionalUnfiled, c.unfiledLines, c.provisionalTotal],
    ];
    for (const month of r.months) {
      for (const x of com.rows.filter((row) => row.month === month)) rows.push([l.month(month), name.get(x.branchId) ?? "", ...figures(x, true)]);
      if (multi) rows.push([l.monthTotal(month), null, ...figures(com.byMonth[month], false)]);
    }
    rows.push([l.totals, null, ...figures(com.total, false)]);
    sheets.push({ name: l.sheets.commission, rows, widths: [16, 22, 18, 14, 14, 18, 14, 18, 14, 18] });
  }
  return sheets;
}
