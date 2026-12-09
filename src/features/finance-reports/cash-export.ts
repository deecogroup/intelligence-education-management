// The Excel file of the cash report (issue #167): sheet 1 per month and branch (the same figures as
// the page), then the refunds, transfers and pauses behind them. VND as numbers. Pure.
import type { PaymentMethod } from "@/db/schema";
import type { XlsxCell, XlsxSheet } from "@/lib/xlsx/write";
import type { CashFigures, CashRow } from "./cash-model";

type Report = {
  from: string;
  to: string;
  rows: CashRow[];
  total: CashFigures;
  details: {
    refunds: { branchName: string; studentCode: string; studentName: string; courseName: string; paidOn: string; effectiveOn: string; amountVnd: number; method: PaymentMethod | null; endsEnrolment: boolean }[];
    transfers: { branchName: string; studentCode: string; studentName: string; courseName: string; transferOn: string; direction: "out" | "in"; kind: "course" | "branch"; amountVnd: number }[];
    pauses: { branchName: string; studentCode: string; studentName: string; courseName: string; startsOn: string; endsOn: string }[];
  };
};

export type CashExportLabels = {
  sheets: { summary: string; refunds: string; transfers: string; pauses: string };
  /** Title line, e.g. "Từ tháng 01/2026 đến tháng 06/2026". */
  period: (from: string, to: string) => string;
  allBranches: string;
  totals: string;
  month: (m: string) => string;
  columns: Record<
    | "month" | "branch" | "cash" | "bankTransfer" | "card" | "other" | "collected" | "payments" | "refundCount" | "refundAmount" | "net"
    | "transferOutCount" | "transferOutAmount" | "transferInCount" | "transferInAmount" | "pausesStarted" | "pausesEnded" | "pausesActive"
    | "studentCode" | "studentName" | "course" | "paidOn" | "effectiveOn" | "amount" | "method" | "endsEnrolment" | "transferOn" | "direction" | "kind" | "startsOn" | "endsOn",
    string
  >;
  method: (m: PaymentMethod) => string;
  direction: (d: "out" | "in") => string;
  kind: (k: "course" | "branch") => string;
  yes: string;
  no: string;
};

/** `thu-tien-YYYY-MM-YYYY-MM-<today>.xlsx` (one month: `thu-tien-YYYY-MM-<today>.xlsx`). */
export const cashFileName = (from: string, to: string, today: string) => `thu-tien-${from === to ? from : `${from}-${to}`}-${today.replaceAll("-", "")}.xlsx`;

const d = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function cashSheets(r: Report, l: CashExportLabels): XlsxSheet[] {
  const c = l.columns;
  const vnd = (n: number): XlsxCell => ({ vnd: n });
  const figures = (f: CashFigures): XlsxCell[] => [
    vnd(f.byMethodVnd.cash), vnd(f.byMethodVnd.bank_transfer), vnd(f.byMethodVnd.card), vnd(f.byMethodVnd.other), vnd(f.collectedVnd), f.paymentCount,
    f.refundCount, vnd(f.refundVnd), vnd(f.netVnd),
    f.transferOutCount, vnd(f.transferOutVnd), f.transferInCount, vnd(f.transferInVnd),
    f.pausesStarted, f.pausesEnded, f.pausesActive,
  ];
  const summary: XlsxCell[][] = [
    [l.period(r.from, r.to)],
    [c.month, c.branch, c.cash, c.bankTransfer, c.card, c.other, c.collected, c.payments, c.refundCount, c.refundAmount, c.net, c.transferOutCount, c.transferOutAmount, c.transferInCount, c.transferInAmount, c.pausesStarted, c.pausesEnded, c.pausesActive],
    ...r.rows.map((x): XlsxCell[] => [l.month(x.month), x.branchId === null ? l.allBranches : x.branchName, ...figures(x)]),
    [l.totals, null, ...figures(r.total)],
  ];
  const refunds: XlsxCell[][] = [
    [c.branch, c.studentCode, c.studentName, c.course, c.paidOn, c.effectiveOn, c.amount, c.method, c.endsEnrolment],
    ...r.details.refunds.map((x): XlsxCell[] => [x.branchName, x.studentCode, x.studentName, x.courseName, d(x.paidOn), d(x.effectiveOn), vnd(x.amountVnd), x.method ? l.method(x.method) : null, x.endsEnrolment ? l.yes : l.no]),
  ];
  const transfers: XlsxCell[][] = [
    [c.branch, c.studentCode, c.studentName, c.course, c.transferOn, c.direction, c.kind, c.amount],
    ...r.details.transfers.map((x): XlsxCell[] => [x.branchName, x.studentCode, x.studentName, x.courseName, d(x.transferOn), l.direction(x.direction), l.kind(x.kind), vnd(x.amountVnd)]),
  ];
  const pauses: XlsxCell[][] = [
    [c.branch, c.studentCode, c.studentName, c.course, c.startsOn, c.endsOn],
    ...r.details.pauses.map((x): XlsxCell[] => [x.branchName, x.studentCode, x.studentName, x.courseName, d(x.startsOn), d(x.endsOn)]),
  ];
  return [
    { name: l.sheets.summary, rows: summary, widths: [14, 22, 16, 16, 16, 16, 18, 12, 12, 16, 18, 12, 16, 12, 16, 12, 12, 12] },
    { name: l.sheets.refunds, rows: refunds, widths: [22, 14, 26, 26, 14, 14, 16, 16, 14] },
    { name: l.sheets.transfers, rows: transfers, widths: [22, 14, 26, 26, 14, 12, 18, 16] },
    { name: l.sheets.pauses, rows: pauses, widths: [22, 14, 26, 26, 14, 14] },
  ];
}
