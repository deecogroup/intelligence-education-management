// The Excel file of the students report (issue #169): sheet 1 per month and branch (the figures of
// the page), then the enrolments and the leavers behind them. Counts and dates only, never money. Pure.
import { LEAVING_REASONS, type LeavingReason } from "@/db/schema";
import type { XlsxCell, XlsxSheet } from "@/lib/xlsx/write";
import type { StudentReportCombined, StudentReportFigures, StudentReportRow } from "./model";

type Report = {
  from: string;
  to: string;
  rows: StudentReportRow[];
  combined: StudentReportCombined[];
  total: StudentReportFigures;
};
export type ExportEnrolment = { month: string; branchName: string; kind: "new" | "renewal" | "returning"; studentCode: string | null; studentName: string | null; courseName: string; startDate: string; salespersonName: string | null };
export type ExportLeaver = { month: string; branchName: string; studentCode: string | null; studentName: string | null; leftOn: string; leavingReason: LeavingReason | null; returnedOn: string | null };

export type StudentReportExportLabels = {
  sheets: { summary: string; enrolments: string; leavers: string };
  period: (from: string, to: string) => string;
  allBranches: string;
  totals: string;
  month: (m: string) => string;
  columns: Record<"month" | "branch" | "new" | "renewal" | "returning" | "left" | "none" | "kind" | "studentCode" | "studentName" | "course" | "startDate" | "salesperson" | "leftOn" | "reason" | "returnedOn", string>;
  kind: (k: "new" | "renewal" | "returning") => string;
  reason: (r: LeavingReason | "none") => string;
  stillLeft: string;
};

/** `hoc-vien-YYYY-MM[-YYYY-MM]-<today>.xlsx`. */
export const studentReportFileName = (from: string, to: string, today: string) => `hoc-vien-${from === to ? from : `${from}-${to}`}-${today.replaceAll("-", "")}.xlsx`;

const d = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function studentReportSheets(r: Report, enrolments: ExportEnrolment[], leavers: ExportLeaver[], l: StudentReportExportLabels): XlsxSheet[] {
  const c = l.columns;
  const figures = (f: StudentReportFigures): XlsxCell[] => [f.newCount, f.renewalCount, f.returningCount, f.leftCount, ...LEAVING_REASONS.map((k) => f.leftByReason[k]), f.leftByReason.none];
  const multi = new Set(r.rows.map((x) => x.branchId)).size > 1;
  const summary: XlsxCell[][] = [
    [l.period(r.from, r.to)],
    [c.month, c.branch, c.new, c.renewal, c.returning, c.left, ...LEAVING_REASONS.map((k) => l.reason(k)), c.none],
  ];
  for (const comb of r.combined) {
    for (const x of r.rows.filter((x) => x.month === comb.month)) summary.push([l.month(x.month), x.branchName, ...figures(x)]);
    if (multi) summary.push([l.month(comb.month), l.allBranches, ...figures(comb)]);
  }
  summary.push([l.totals, null, ...figures(r.total)]);
  const enrolmentRows: XlsxCell[][] = [
    [c.month, c.branch, c.kind, c.studentCode, c.studentName, c.course, c.startDate, c.salesperson],
    ...enrolments.map((x): XlsxCell[] => [l.month(x.month), x.branchName, l.kind(x.kind), x.studentCode, x.studentName, x.courseName, d(x.startDate), x.salespersonName]),
  ];
  const leaverRows: XlsxCell[][] = [
    [c.month, c.branch, c.studentCode, c.studentName, c.leftOn, c.reason, c.returnedOn],
    ...leavers.map((x): XlsxCell[] => [l.month(x.month), x.branchName, x.studentCode, x.studentName, d(x.leftOn), l.reason(x.leavingReason ?? "none"), x.returnedOn ? d(x.returnedOn) : l.stillLeft]),
  ];
  return [
    { name: l.sheets.summary, rows: summary, widths: [16, 22, 14, 12, 14, 12, 12, 14, 16, 12, 22, 12, 16] },
    { name: l.sheets.enrolments, rows: enrolmentRows, widths: [16, 22, 14, 14, 26, 26, 14, 22] },
    { name: l.sheets.leavers, rows: leaverRows, widths: [16, 22, 14, 26, 14, 22, 16] },
  ];
}
