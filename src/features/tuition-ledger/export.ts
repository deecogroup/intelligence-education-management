// The Excel file of the tuition ledger (issue #89 AC4): Vietnamese headers from the i18n files,
// VND as numbers with a thousands separator, dates as dd/MM/yyyy text, a totals row and, when the
// 10,000 row cap cut the list, a note. Pure: the route handler loads the data and writes the audit.
import { excelSerial, type XlsxCell, type XlsxSheet } from "@/lib/xlsx/write";
import { TUITION_LEDGER_EXPORT_MAX } from "@/modules/records/ledger-params";
import type { TuitionLedgerExport } from "@/modules/records/ledger";

export type LedgerExportLabels = {
  sheet: string;
  columns: {
    student: string;
    code: string;
    course: string;
    branch: string;
    salesperson: string;
    enrolmentStatus: string;
    agreedPrice: string;
    paid: string;
    balance: string;
    credit: string;
    status: string;
    nextDue: string;
    nextDueAmount: string;
    /** Overdue today (#257): the amount and the due date of the oldest overdue instalment. */
    overdueAmount: string;
    overdueSince: string;
  };
  totals: string;
  /** Text of the truncation note. */
  truncated: (max: number, total: number) => string;
  enrolmentStatus: (s: string) => string;
  tuitionStatus: (s: string) => string;
};

/** `so-hoc-phi-YYYYMMDD.xlsx` for a calendar date `YYYY-MM-DD` (the center's today). */
export const ledgerFileName = (today: string) => `so-hoc-phi-${today.replaceAll("-", "")}.xlsx`;

const dateCell = (iso: string | null): XlsxCell => {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  return m ? { date: excelSerial(Number(m[1]), Number(m[2]), Number(m[3])) } : null;
};

export function ledgerSheet(data: TuitionLedgerExport, l: LedgerExportLabels): XlsxSheet {
  const c = l.columns;
  const header = [c.student, c.code, c.course, c.branch, c.salesperson, c.enrolmentStatus, c.agreedPrice, c.paid, c.balance, c.credit, c.status, c.nextDue, c.nextDueAmount, c.overdueAmount, c.overdueSince];
  const vnd = (n: number | null): XlsxCell => (n === null ? null : { vnd: n });
  const rows: XlsxCell[][] = data.items.map((r) => [
    r.studentName ?? "",
    r.studentCode ?? "",
    r.courseName ?? "",
    r.branchName ?? "",
    r.salespersonName ?? "",
    l.enrolmentStatus(r.enrolmentStatus),
    vnd(r.agreedPriceVnd),
    vnd(r.paidVnd),
    // Balance owed (never negative) and credit (overpaid) in separate columns, like the screen.
    vnd(r.balanceVnd === null ? null : Math.max(r.balanceVnd, 0)),
    vnd(r.balanceVnd !== null && r.balanceVnd < 0 ? -r.balanceVnd : null),
    l.tuitionStatus(r.status),
    dateCell(r.nextDueDate),
    vnd(r.nextDueVnd),
    vnd(r.overdueVnd),
    dateCell(r.overdueSince),
  ]);
  const t = data.totals;
  const out: XlsxCell[][] = [header, ...rows, [l.totals, null, null, null, null, null, vnd(t.agreedPriceVnd), vnd(t.paidVnd), vnd(t.outstandingVnd), vnd(t.creditVnd), null, null, null, null, null]];
  if (data.truncated) out.push([l.truncated(TUITION_LEDGER_EXPORT_MAX, t.rowCount)]);
  return { name: l.sheet, rows: out, widths: [28, 14, 24, 22, 22, 14, 16, 16, 16, 16, 20, 14, 16, 16, 14] };
}
