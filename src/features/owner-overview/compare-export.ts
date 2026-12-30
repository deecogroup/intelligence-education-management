// The Excel file of the branch comparison (issue #160). One sheet: the branches in the table's current order, the visible
// figures as numbers (đồng whole, rates with one decimal), then the figures a branch is best and worst at, in words. Labels are
// injected (no i18n here). Pure. Never a restricted figure: the caller passes only the figures the user may see.
import { columnName, type XlsxCell, type XlsxSheet } from "@/lib/xlsx/write";
import type { CompareColumn } from "./compare-figures";
import type { CompareBy } from "./compare-group-figures";
import type { CompareExtremes, CompareRow } from "./compare-model";

export type CompareExportLabels = {
  sheet: (by: CompareBy) => string;
  /** Title line, e.g. "So sánh chi nhánh, tháng 11/2025" (or courses, or levels, #505). */
  title: (month: string, by: CompareBy) => string;
  /** Header of the first column: branch, course or level. */
  first: (by: CompareBy) => string;
  /** Name of the "no level set" row (#505). */
  noLevel: string;
  best: string;
  worst: string;
  figure: (key: string) => string;
};

const FILE_PREFIX: Record<CompareBy, string> = { branch: "so-sanh-chi-nhanh", course: "so-sanh-khoa-hoc", level: "so-sanh-trinh-do" };

/** `so-sanh-chi-nhanh-YYYY-MM-YYYYMMDD.xlsx` (`so-sanh-khoa-hoc-...` for courses, `so-sanh-trinh-do-...` for levels). */
export const comparisonFileName = (month: string, today: string, by: CompareBy = "branch") => `${FILE_PREFIX[by]}-${month}-${today.replaceAll("-", "")}.xlsx`;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function comparisonSheets(input: { month: string; by?: CompareBy; rows: readonly CompareRow[]; figures: readonly CompareColumn[]; extremes: CompareExtremes }, l: CompareExportLabels): XlsxSheet[] {
  const { rows, figures, extremes } = input;
  const by = input.by ?? "branch";
  const cell = (f: CompareColumn, v: number | null | undefined): XlsxCell => {
    if (v === null || v === undefined) return null;
    if (f.unit === "vnd") return { vnd: v };
    if (f.unit === "count") return v;
    return round1(v);
  };
  const marks = (rowId: string, side: "best" | "worst") =>
    figures
      .filter((f) => extremes[f.key]?.[side].includes(rowId))
      .map((f) => l.figure(f.key))
      .join(", ");
  const sheetRows: XlsxCell[][] = [
    [l.title(input.month, by)],
    [l.first(by), ...figures.map((f) => l.figure(f.key)), l.best, l.worst],
    ...rows.map((r): XlsxCell[] => [r.name, ...figures.map((f) => cell(f, r.values[f.key])), marks(r.id, "best") || null, marks(r.id, "worst") || null]),
  ];
  return [{ name: l.sheet(by), rows: sheetRows, merges: [`A1:${columnName(figures.length + 2)}1`], widths: [24, ...figures.map(() => 18), 36, 36] }];
}
