// The Excel file of the branch comparison (issue #160). One sheet: the branches in the table's current order, the visible
// figures as numbers (đồng whole, rates with one decimal), then the figures a branch is best and worst at, in words. Labels are
// injected (no i18n here). Pure. Never a restricted figure: the caller passes only the figures the user may see.
import { columnName, type XlsxCell, type XlsxSheet } from "@/lib/xlsx/write";
import type { CompareFigure } from "./compare-figures";
import type { CompareExtremes, CompareRow } from "./compare-model";

export type CompareExportLabels = {
  sheet: string;
  /** Title line, e.g. "So sánh chi nhánh – tháng 11/2025". */
  title: (month: string) => string;
  branch: string;
  best: string;
  worst: string;
  figure: (key: string) => string;
};

/** `so-sanh-chi-nhanh-YYYY-MM-YYYYMMDD.xlsx` */
export const comparisonFileName = (month: string, today: string) => `so-sanh-chi-nhanh-${month}-${today.replaceAll("-", "")}.xlsx`;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function comparisonSheets(input: { month: string; rows: readonly CompareRow[]; figures: readonly CompareFigure[]; extremes: CompareExtremes }, l: CompareExportLabels): XlsxSheet[] {
  const { rows, figures, extremes } = input;
  const cell = (f: CompareFigure, v: number | null | undefined): XlsxCell => {
    if (v === null || v === undefined) return null;
    if (f.unit === "vnd") return { vnd: v };
    if (f.unit === "count") return v;
    return round1(v);
  };
  const marks = (branchId: string, side: "best" | "worst") =>
    figures
      .filter((f) => extremes[f.key]?.[side].includes(branchId))
      .map((f) => l.figure(f.key))
      .join(", ");
  const sheetRows: XlsxCell[][] = [
    [l.title(input.month)],
    [l.branch, ...figures.map((f) => l.figure(f.key)), l.best, l.worst],
    ...rows.map((r): XlsxCell[] => [r.name, ...figures.map((f) => cell(f, r.values[f.key])), marks(r.branchId, "best") || null, marks(r.branchId, "worst") || null]),
  ];
  return [{ name: l.sheet, rows: sheetRows, merges: [`A1:${columnName(figures.length + 2)}1`], widths: [24, ...figures.map(() => 18), 36, 36] }];
}
