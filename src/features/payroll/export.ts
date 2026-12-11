// Pay statement exports (issue #143 AC4): the period's Excel workbook and the labels the PDF shares. Pure: no
// database, no next/*. Every label comes in through PayrollExportLabels (messages/vi.json, namespace
// `payroll.export`), so this file holds no user-facing text. Amounts are whole VND (`{vnd}` cells, `#,##0`, never
// floats); days are `{date}` serials of the session's local day in the tenant's time zone. Drafts are marked.
import type { PayRateUnit, PayStatementStatus } from "@/db";
import { excelSerial, writeXlsx, type XlsxCell } from "@/lib/xlsx/write";
import { adjustmentKindOf } from "./form";

export type PayrollExportLabels = {
  /** `range` is `dd/mm/yyyy – dd/mm/yyyy`. */
  title: (range: string) => string;
  statementTitle: (range: string) => string;
  draftMark: string;
  status: Record<PayStatementStatus, string>;
  sheets: { summary: string; detail: string };
  fields: { center: string; period: string; teacher: string; branch: string; status: string; approvedAt: string; lineCount: string; total: string; branchTotal: string };
  columns: {
    teacher: string;
    branch: string;
    status: string;
    taughtLines: string;
    adjustments: string;
    total: string;
    date: string;
    time: string;
    class: string;
    unit: string;
    quantity: string;
    rate: string;
    amount: string;
    kind: string;
    note: string;
  };
  kinds: { session: string; bonus: string; deduction: string };
  units: Record<PayRateUnit, string>;
  teacherTotalRow: string;
  grandTotalRow: string;
  unpriced: string;
  substitute: string;
  /** The PDF of a branch manager or an HR/accountant of some branches lists only their branches. */
  limitedNote: string;
  rate: { per_session: (amount: string) => string; per_hour: (amount: string) => string };
  quantity: { per_session: (n: number) => string; per_hour: (n: number) => string };
};

export type PayrollExportCenter = { name: string; logoUrl: string | null; timeZone: string };

export type PayrollFile = { filename: string; contentType: string; bytes: Uint8Array };
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const PDF_TYPE = "application/pdf";

export type ExportPart = {
  statementId: string;
  teacherId: string;
  teacherName: string;
  branchId: string;
  branchName: string;
  status: PayStatementStatus;
  taughtLineCount: number;
  adjustmentLineCount: number;
  /** Sum of the part's adjustment lines (signed). */
  adjustmentsVnd: number;
  /** Sum of all the part's lines (unpriced counting 0). */
  totalVnd: number;
};

export type ExportLine = {
  statementId: string;
  teacherName: string;
  branchName: string;
  status: PayStatementStatus;
  kind: "session" | "adjustment";
  startsAt: string | null;
  endsAt: string | null;
  className: string | null;
  substitute: boolean;
  unit: PayRateUnit | null;
  quantity: number | null;
  rateVnd: number | null;
  /** Null on a session line with no rate. */
  amountVnd: number | null;
  note: string | null;
};

export const rangeText = (startsOn: string, endsOn: string): string => {
  const f = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  return `${f(startsOn)} – ${f(endsOn)}`;
};

const dayIn = (iso: string, timeZone: string): string => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const timeIn = (iso: string, timeZone: string): string => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** An instant as an Excel date cell for the day it falls on in `timeZone`. */
export function dateCellIn(iso: string | null, timeZone: string): XlsxCell {
  if (!iso) return null;
  const [y, m, d] = dayIn(iso, timeZone).split("-").map(Number);
  return { date: excelSerial(y, m, d) };
}

export const timeRangeIn = (startsAt: string | null, endsAt: string | null, timeZone: string): string =>
  startsAt && endsAt ? `${timeIn(startsAt, timeZone)}–${timeIn(endsAt, timeZone)}` : "";

function safeSum(values: number[]): number {
  const n = values.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(n)) throw new Error("payroll export total is not a safe integer");
  return n;
}

/** The kind column of a line: the session, a bonus or a deduction. */
export const lineKindLabel = (l: Pick<ExportLine, "kind" | "amountVnd">, labels: PayrollExportLabels): string =>
  l.kind === "session" ? labels.kinds.session : labels.kinds[adjustmentKindOf(l.amountVnd)];

/**
 * The period workbook: "Tổng hợp" (one row per teacher and branch part, a total row after each teacher's parts and a
 * grand total) and "Chi tiết" (one row per line). Parts and lines arrive in teacher, branch order.
 */
export function payrollWorkbook(
  input: { startsOn: string; endsOn: string; parts: ExportPart[]; lines: ExportLine[] },
  center: PayrollExportCenter,
  labels: PayrollExportLabels,
): Uint8Array {
  const c = labels.columns;
  const f = labels.fields;
  const includesDraft = input.parts.some((p) => p.status === "draft");
  const summary: XlsxCell[][] = [
    [labels.title(rangeText(input.startsOn, input.endsOn))],
    ...(includesDraft ? [[labels.draftMark]] : []),
    [f.center, center.name],
    [],
    [c.teacher, c.branch, c.status, c.taughtLines, c.adjustments, c.total],
  ];
  const byTeacher = new Map<string, ExportPart[]>();
  for (const p of input.parts) byTeacher.set(p.teacherId, [...(byTeacher.get(p.teacherId) ?? []), p]);
  for (const parts of byTeacher.values()) {
    for (const p of parts) {
      summary.push([p.teacherName, p.branchName, labels.status[p.status], p.taughtLineCount, { vnd: p.adjustmentsVnd }, { vnd: p.totalVnd }]);
    }
    summary.push([
      parts[0].teacherName,
      labels.teacherTotalRow,
      "",
      safeSum(parts.map((p) => p.taughtLineCount)),
      { vnd: safeSum(parts.map((p) => p.adjustmentsVnd)) },
      { vnd: safeSum(parts.map((p) => p.totalVnd)) },
    ]);
  }
  summary.push(["", labels.grandTotalRow, "", safeSum(input.parts.map((p) => p.taughtLineCount)), { vnd: safeSum(input.parts.map((p) => p.adjustmentsVnd)) }, { vnd: safeSum(input.parts.map((p) => p.totalVnd)) }]);

  const detail: XlsxCell[][] = [[c.teacher, c.branch, c.status, c.date, c.time, c.class, c.kind, c.unit, c.quantity, c.rate, c.amount, c.note]];
  for (const l of input.lines) {
    detail.push([
      l.teacherName,
      l.branchName,
      labels.status[l.status],
      dateCellIn(l.startsAt, center.timeZone),
      timeRangeIn(l.startsAt, l.endsAt, center.timeZone),
      l.className ?? "",
      lineKindLabel(l, labels),
      l.unit ? labels.units[l.unit] : "",
      l.quantity,
      l.rateVnd === null ? "" : { vnd: l.rateVnd },
      l.amountVnd === null ? "" : { vnd: l.amountVnd },
      l.kind === "adjustment" ? (l.note ?? "") : l.amountVnd === null ? labels.unpriced : l.substitute ? labels.substitute : "",
    ]);
  }
  return writeXlsx([
    { name: labels.sheets.summary, rows: summary, widths: [28, 24, 14, 14, 18, 18] },
    { name: labels.sheets.detail, rows: detail, widths: [28, 24, 14, 12, 14, 26, 14, 12, 12, 16, 16, 40] },
  ]);
}
