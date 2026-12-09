// Commission statement exports (issue #153, contract §6): the Excel workbooks and the model the PDF draws.
// Pure: no database, no next/*. Every label comes in through StatementExportLabels (messages/vi.json,
// namespace `commissionStatements`), so this file holds no user-facing text. Amounts are whole VND
// (`{vnd}` cells); dates are `{date}` serials of the lines' local dates.
import { writeXlsx, excelSerial, type XlsxCell, type XlsxSheet } from "@/lib/xlsx/write";
import type { CommissionStatementDetail, CommissionStatementLine, CommissionStatementSummary } from "./service";

export type StatementExportLabels = {
  /** `monthText` is `MM/YYYY`. */
  title: (monthText: string) => string;
  draftMark: string;
  status: Record<"draft" | "approved", string>;
  sheets: { summary: string; detail: string };
  fields: {
    center: string;
    branch: string;
    salesperson: string;
    month: string;
    status: string;
    approvedBy: string;
    approvedAt: string;
    lineCount: string;
    revenue: string;
    linesTotal: string;
    tierBonus: string;
    total: string;
  };
  columns: {
    date: string;
    kind: string;
    student: string;
    course: string;
    receipt: string;
    enrolmentKind: string;
    base: string;
    rate: string;
    fixed: string;
    amount: string;
    carriedOver: string;
    salesperson: string;
    status: string;
    lineCount: string;
    revenue: string;
    linesTotal: string;
    tierBonus: string;
    total: string;
  };
  kinds: Record<"payment" | "payment_void" | "refund", string>;
  enrolmentKinds: Record<"new" | "renewal", string>;
  /** The marker in the "carried over" column. */
  carriedOverMark: string;
  totalsRow: string;
  studentMovedAway: string;
  /** "From 50.000.000 ₫: 2%" style text for the statement's tier; null amounts are hidden from the viewer. */
  tierText: (tier: NonNullable<CommissionStatementDetail["tier"]>) => string;
  /** A rate in basis points, e.g. 550 -> "5,5%". */
  percent: (percentBp: number) => string;
};

export type StatementExportCenter = { name: string; logoUrl: string | null; timeZone: string };

export type StatementFile = { filename: string; contentType: string; bytes: Uint8Array };
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const PDF_TYPE = "application/pdf";

/** A statement's month `YYYY-MM` as `MM/YYYY`. */
export const monthText = (month: string): string => `${month.slice(5, 7)}/${month.slice(0, 4)}`;

/** `YYYY-MM-DD` as an Excel date cell. */
export function dateCell(date: string): XlsxCell {
  const [y, m, d] = date.split("-").map(Number);
  return { date: excelSerial(y, m, d) };
}

/** An instant as an Excel date cell for the day it falls on in `timeZone`. */
export function instantDateCell(iso: string | null, timeZone: string): XlsxCell {
  if (!iso) return null;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return dateCell(day);
}

/** The percent of a rate in basis points: 500 -> "5", 550 -> "5,5". */
export const percentText = (percentBp: number): string => String(percentBp / 100).replace(".", ",");

const lineRow = (l: CommissionStatementLine, labels: StatementExportLabels, withSales: string | null): XlsxCell[] => [
  ...(withSales !== null ? [withSales] : []),
  dateCell(l.earnedOn),
  labels.kinds[l.kind],
  l.studentMovedAway ? labels.studentMovedAway : l.studentName,
  l.courseName,
  l.receiptNumber ?? "",
  labels.enrolmentKinds[l.enrolmentKind],
  { vnd: l.baseVnd },
  l.percentBp === null ? "" : labels.percent(l.percentBp),
  l.fixedVnd === null ? "" : { vnd: l.fixedVnd },
  { vnd: l.amountVnd },
  l.carriedOver ? labels.carriedOverMark : "",
];

const detailHeader = (labels: StatementExportLabels, withSales: boolean): string[] => [
  ...(withSales ? [labels.columns.salesperson] : []),
  labels.columns.date,
  labels.columns.kind,
  labels.columns.student,
  labels.columns.course,
  labels.columns.receipt,
  labels.columns.enrolmentKind,
  labels.columns.base,
  labels.columns.rate,
  labels.columns.fixed,
  labels.columns.amount,
  labels.columns.carriedOver,
];

/** One statement: "Tổng hợp" (label/value rows) and "Chi tiết" (one row per line). */
export function statementWorkbook(s: CommissionStatementDetail, center: StatementExportCenter, labels: StatementExportLabels): Uint8Array {
  const f = labels.fields;
  const tierValue: XlsxCell[] = [f.tierBonus, { vnd: s.tierBonusVnd }, s.tier ? labels.tierText(s.tier) : ""];
  const summary: XlsxCell[][] = [
    [labels.title(monthText(s.month))],
    ...(s.status === "draft" ? [[labels.draftMark]] : []),
    [f.center, center.name],
    [f.branch, s.branchName],
    [f.salesperson, s.salesName],
    [f.month, monthText(s.month)],
    [f.status, labels.status[s.status]],
    [f.approvedBy, s.approvedByName ?? ""],
    [f.approvedAt, instantDateCell(s.approvedAt, center.timeZone)],
    [f.lineCount, s.lineCount],
    [f.revenue, { vnd: s.revenueVnd }],
    [f.linesTotal, { vnd: s.linesTotalVnd }],
    tierValue,
    [f.total, { vnd: s.totalVnd }],
  ];
  const detail: XlsxCell[][] = [detailHeader(labels, false), ...s.lines.map((l) => lineRow(l, labels, null))];
  const sheets: XlsxSheet[] = [
    { name: labels.sheets.summary, rows: summary, widths: [28, 30, 40] },
    { name: labels.sheets.detail, rows: detail, widths: [12, 16, 26, 28, 16, 14, 18, 10, 16, 16, 22] },
  ];
  return writeXlsx(sheets);
}

/** All statements of a branch and month: one row each plus a totals row, and every line with its salesperson. */
export function monthWorkbook(
  statements: { summary: CommissionStatementSummary; lines: CommissionStatementLine[] }[],
  labels: StatementExportLabels,
): Uint8Array {
  const c = labels.columns;
  const head: XlsxCell[] = [c.salesperson, c.status, c.lineCount, c.revenue, c.linesTotal, c.tierBonus, c.total];
  const rows: XlsxCell[][] = statements.map(({ summary: s }) => [
    s.salesName,
    labels.status[s.status],
    s.lineCount,
    { vnd: s.revenueVnd },
    { vnd: s.linesTotalVnd },
    { vnd: s.tierBonusVnd },
    { vnd: s.totalVnd },
  ]);
  const sum = (pick: (s: CommissionStatementSummary) => number) => {
    const n = statements.reduce((t, x) => t + pick(x.summary), 0);
    if (!Number.isSafeInteger(n)) throw new Error("commission export total is not a safe integer");
    return n;
  };
  const totals: XlsxCell[] = [
    labels.totalsRow,
    "",
    sum((s) => s.lineCount),
    { vnd: sum((s) => s.revenueVnd) },
    { vnd: sum((s) => s.linesTotalVnd) },
    { vnd: sum((s) => s.tierBonusVnd) },
    { vnd: sum((s) => s.totalVnd) },
  ];
  const detail: XlsxCell[][] = [detailHeader(labels, true), ...statements.flatMap(({ summary, lines }) => lines.map((l) => lineRow(l, labels, summary.salesName)))];
  return writeXlsx([
    { name: labels.sheets.summary, rows: [head, ...rows, totals], widths: [28, 14, 10, 18, 18, 18, 18] },
    { name: labels.sheets.detail, rows: detail, widths: [26, 12, 16, 26, 28, 16, 14, 18, 10, 16, 16, 22] },
  ]);
}
