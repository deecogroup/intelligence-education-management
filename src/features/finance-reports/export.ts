// The Excel file of the "Earned and outstanding" report (issue #168): sheet 1 per branch and
// course, sheet 2 overdue by age. Vietnamese headers from the i18n files, VND as numbers. Pure.
import type { XlsxCell, XlsxSheet } from "@/lib/xlsx/write";
import type { OverdueAgeBucket } from "@/modules/records/overdue-params";

type ReportShape = {
  month: string;
  monthEnd: string;
  rows: {
    branchName: string;
    courseName: string;
    earnedInPeriodVnd: number;
    earnedToDateVnd: number;
    paidVnd: number;
    receivedNotEarnedVnd: number;
    outstandingVnd: number;
    noPriceCount: number;
  }[];
  total: { earnedInPeriodVnd: number; earnedToDateVnd: number; paidVnd: number; receivedNotEarnedVnd: number; outstandingVnd: number; noPriceCount: number };
  overdue: {
    buckets: { bucket: OverdueAgeBucket; amountVnd: number; enrolmentCount: number; studentCount: number }[];
    total: { amountVnd: number; enrolmentCount: number; studentCount: number };
  };
};

export type EarnedOutstandingExportLabels = {
  earnedSheet: string;
  overdueSheet: string;
  columns: {
    branch: string;
    course: string;
    earnedInPeriod: string;
    earnedToDate: string;
    paid: string;
    receivedNotEarned: string;
    outstanding: string;
    noPrice: string;
    bucket: string;
    amount: string;
    enrolments: string;
    students: string;
  };
  totals: string;
  /** Title line with the month end, e.g. "Đến hết ngày 31/12/2026". */
  asOf: (monthEnd: string) => string;
  overdueAsOfToday: string;
  bucket: (b: OverdueAgeBucket) => string;
};

/** `doanh-thu-cong-no-YYYY-MM-<today>.xlsx`. */
export const earnedOutstandingFileName = (month: string, today: string) => `doanh-thu-cong-no-${month}-${today.replaceAll("-", "")}.xlsx`;

export function earnedOutstandingSheets(r: ReportShape, l: EarnedOutstandingExportLabels): XlsxSheet[] {
  const c = l.columns;
  const vnd = (n: number): XlsxCell => ({ vnd: n });
  const earned: XlsxCell[][] = [
    [l.asOf(r.monthEnd)],
    [c.branch, c.course, c.earnedInPeriod, c.earnedToDate, c.paid, c.receivedNotEarned, c.outstanding, c.noPrice],
    ...r.rows.map((x): XlsxCell[] => [x.branchName, x.courseName, vnd(x.earnedInPeriodVnd), vnd(x.earnedToDateVnd), vnd(x.paidVnd), vnd(x.receivedNotEarnedVnd), vnd(x.outstandingVnd), x.noPriceCount]),
    [l.totals, null, vnd(r.total.earnedInPeriodVnd), vnd(r.total.earnedToDateVnd), vnd(r.total.paidVnd), vnd(r.total.receivedNotEarnedVnd), vnd(r.total.outstandingVnd), r.total.noPriceCount],
  ];
  const overdue: XlsxCell[][] = [
    [l.overdueAsOfToday],
    [c.bucket, c.amount, c.enrolments, c.students],
    ...r.overdue.buckets.map((b): XlsxCell[] => [l.bucket(b.bucket), vnd(b.amountVnd), b.enrolmentCount, b.studentCount]),
    [l.totals, vnd(r.overdue.total.amountVnd), r.overdue.total.enrolmentCount, r.overdue.total.studentCount],
  ];
  return [
    { name: l.earnedSheet, rows: earned, widths: [22, 26, 18, 18, 18, 20, 18, 14] },
    { name: l.overdueSheet, rows: overdue, widths: [22, 18, 14, 14] },
  ];
}
