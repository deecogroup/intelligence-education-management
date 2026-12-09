// Pay and commission per month and branch (issue #170). Pure: the service reads the rows of
// app_pay_report_months / app_commission_report_months (one per branch and month that has anything)
// and this fills every month x branch of the range with zeros and adds the totals.
// Approved amounts are final; provisional amounts (drafts, and commission not yet on a statement)
// are kept in their own fields and never added into an approved figure (defaults row 240).
import { monthsBetween } from "./cash-params";

export type PayCell = {
  approvedVnd: number;
  approvedStatementCount: number;
  approvedTeacherCount: number;
  draftVnd: number;
  draftStatementCount: number;
  draftTeacherCount: number;
  /** Draft session lines without a rate: their amount is not in `draftVnd`. */
  unpricedLineCount: number;
  /** A draft statement is part of this cell: `draftVnd` is provisional. */
  provisional: boolean;
};

export type CommissionCell = {
  approvedVnd: number;
  approvedStatementCount: number;
  approvedSalesCount: number;
  draftVnd: number;
  draftStatementCount: number;
  unfiledVnd: number;
  unfiledLineCount: number;
  /** draftVnd + unfiledVnd: everything that may still change. */
  provisionalVnd: number;
  provisional: boolean;
};

export type PayDbRow = { branchId: string; month: string } & Omit<PayCell, "provisional">;
export type CommissionDbRow = { branchId: string; month: string } & Omit<CommissionCell, "provisional" | "provisionalVnd">;

export type PayCommissionReportModel = {
  months: string[];
  pay: { rows: ({ branchId: string; month: string } & PayCell)[]; byMonth: Record<string, PayCell>; total: PayCell };
  commission: { rows: ({ branchId: string; month: string } & CommissionCell)[]; byMonth: Record<string, CommissionCell>; total: CommissionCell } | null;
};

export const emptyPayCell = (): PayCell => ({ approvedVnd: 0, approvedStatementCount: 0, approvedTeacherCount: 0, draftVnd: 0, draftStatementCount: 0, draftTeacherCount: 0, unpricedLineCount: 0, provisional: false });

export const emptyCommissionCell = (): CommissionCell => ({ approvedVnd: 0, approvedStatementCount: 0, approvedSalesCount: 0, draftVnd: 0, draftStatementCount: 0, unfiledVnd: 0, unfiledLineCount: 0, provisionalVnd: 0, provisional: false });

export function payCell(r: Omit<PayCell, "provisional">): PayCell {
  return { ...r, provisional: r.draftStatementCount > 0 };
}

export function commissionCell(r: Omit<CommissionCell, "provisional" | "provisionalVnd">): CommissionCell {
  return { ...r, provisionalVnd: r.draftVnd + r.unfiledVnd, provisional: r.draftStatementCount > 0 || r.unfiledLineCount > 0 };
}

/** Teacher and salesperson counts add up as person-months: the same person in two months or branches counts in each. */
export function addPay(a: PayCell, b: PayCell): PayCell {
  return payCell({
    approvedVnd: a.approvedVnd + b.approvedVnd,
    approvedStatementCount: a.approvedStatementCount + b.approvedStatementCount,
    approvedTeacherCount: a.approvedTeacherCount + b.approvedTeacherCount,
    draftVnd: a.draftVnd + b.draftVnd,
    draftStatementCount: a.draftStatementCount + b.draftStatementCount,
    draftTeacherCount: a.draftTeacherCount + b.draftTeacherCount,
    unpricedLineCount: a.unpricedLineCount + b.unpricedLineCount,
  });
}

export function addCommission(a: CommissionCell, b: CommissionCell): CommissionCell {
  return commissionCell({
    approvedVnd: a.approvedVnd + b.approvedVnd,
    approvedStatementCount: a.approvedStatementCount + b.approvedStatementCount,
    approvedSalesCount: a.approvedSalesCount + b.approvedSalesCount,
    draftVnd: a.draftVnd + b.draftVnd,
    draftStatementCount: a.draftStatementCount + b.draftStatementCount,
    unfiledVnd: a.unfiledVnd + b.unfiledVnd,
    unfiledLineCount: a.unfiledLineCount + b.unfiledLineCount,
  });
}

function grid<C, R extends { branchId: string; month: string }>(
  months: string[],
  branchIds: string[],
  dbRows: R[],
  make: (r: R) => C,
  zero: () => C,
  add: (a: C, b: C) => C,
) {
  const byKey = new Map(dbRows.map((r) => [`${r.branchId}|${r.month}`, r]));
  const rows: ({ branchId: string; month: string } & C)[] = [];
  const byMonth: Record<string, C> = {};
  let total = zero();
  for (const month of months) {
    let monthTotal = zero();
    for (const branchId of branchIds) {
      const db = byKey.get(`${branchId}|${month}`);
      const cell = db ? make(db) : zero();
      rows.push({ branchId, month, ...cell });
      monthTotal = add(monthTotal, cell);
    }
    byMonth[month] = monthTotal;
    total = add(total, monthTotal);
  }
  return { rows, byMonth, total };
}

/** `branchIds` in display order; months oldest first. Rows outside the range or the branches are ignored. */
export function buildPayCommissionReport(q: {
  from: string;
  to: string;
  branchIds: string[];
  pay: PayDbRow[];
  /** Null = the caller may not see commission: no commission part at all. */
  commission: CommissionDbRow[] | null;
}): PayCommissionReportModel {
  const months = monthsBetween(q.from, q.to);
  return {
    months,
    pay: grid(months, q.branchIds, q.pay, payCell, emptyPayCell, addPay),
    commission: q.commission === null ? null : grid(months, q.branchIds, q.commission, commissionCell, emptyCommissionCell, addCommission),
  };
}
