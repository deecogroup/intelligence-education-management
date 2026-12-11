// Pure mapping of the portal tuition readers' rows (migrations 0050, 0119) to the page's model.
// Money is whole VND: the database returns bigint as strings, all far below 2^53.
import type { PaymentMethod } from "@/db";

export type PortalTuitionStatus = "no_price" | "paid" | "partly_paid" | "unpaid";
export type PortalInstalmentStatus = "paid" | "partly_paid" | "unpaid";

export type PortalEnrolmentTuition = {
  enrolmentId: string;
  courseName: string;
  branchName: string;
  enrolmentStatus: string;
  startDate: string;
  endDate: string | null;
  agreedPriceVnd: number | null;
  releasedVnd: number;
  dueVnd: number | null;
  paidVnd: number;
  balanceVnd: number | null;
  status: PortalTuitionStatus;
  nextDue: { date: string; amountVnd: number } | null;
  /** Null when nothing is overdue. */
  overdue: { amountVnd: number; since: string; days: number } | null;
  instalments: { sequence: number; dueDate: string; amountVnd: number; paidVnd: number; releasedVnd: number; status: PortalInstalmentStatus }[];
};

export type PortalMoneyEntry = {
  id: string;
  kind: "payment" | "refund" | "transfer_in" | "transfer_out";
  enrolmentId: string;
  amountVnd: number;
  method: PaymentMethod | null;
  paidAt: Date | null;
  occurredOn: string;
  receiptNumber: string | null;
  /** The download link shows only when set (imported payments, refunds and transfers have none). */
  receiptId: string | null;
};

export type PortalPayments = { enrolments: PortalEnrolmentTuition[]; entries: PortalMoneyEntry[] };

export type TuitionRow = {
  enrolment_id: string;
  course_name: string;
  branch_name: string;
  enrolment_status: string;
  start_date: string;
  end_date: string | null;
  agreed_price_vnd: string | null;
  released_vnd: string;
  due_vnd: string | null;
  paid_vnd: string;
  balance_vnd: string | null;
  status: PortalTuitionStatus;
  next_due_date: string | null;
  next_due_vnd: string | null;
  overdue_vnd: string | null;
  overdue_since: string | null;
  days_overdue: number | null;
};
export type InstalmentRow = {
  enrolment_id: string;
  sequence: number;
  due_date: string;
  amount_vnd: string;
  paid_vnd: string;
  released_vnd: string;
  status: PortalInstalmentStatus;
};
export type EntryRow = {
  entry_id: string;
  kind: PortalMoneyEntry["kind"];
  enrolment_id: string;
  amount_vnd: string;
  method: PaymentMethod | null;
  paid_at: string | Date | null;
  occurred_on: string;
  receipt_number: string | null;
  receipt_id: string | null;
};

const num = (v: string | number | null): number | null => (v === null ? null : Number(v));

export function toEnrolments(tuition: TuitionRow[], instalments: InstalmentRow[]): PortalEnrolmentTuition[] {
  return tuition.map((t) => {
    const overdueVnd = num(t.overdue_vnd) ?? 0;
    return {
      enrolmentId: t.enrolment_id,
      courseName: t.course_name,
      branchName: t.branch_name,
      enrolmentStatus: t.enrolment_status,
      startDate: t.start_date,
      endDate: t.end_date,
      agreedPriceVnd: num(t.agreed_price_vnd),
      releasedVnd: Number(t.released_vnd),
      dueVnd: num(t.due_vnd),
      paidVnd: Number(t.paid_vnd),
      balanceVnd: num(t.balance_vnd),
      status: t.status,
      nextDue: t.next_due_date !== null && t.next_due_vnd !== null ? { date: t.next_due_date, amountVnd: Number(t.next_due_vnd) } : null,
      overdue:
        overdueVnd > 0 && t.overdue_since !== null && t.days_overdue !== null
          ? { amountVnd: overdueVnd, since: t.overdue_since, days: t.days_overdue }
          : null,
      instalments: instalments
        .filter((i) => i.enrolment_id === t.enrolment_id)
        .sort((a, b) => a.sequence - b.sequence)
        .map((i) => ({
          sequence: i.sequence,
          dueDate: i.due_date,
          amountVnd: Number(i.amount_vnd),
          paidVnd: Number(i.paid_vnd),
          releasedVnd: Number(i.released_vnd),
          status: i.status,
        })),
    };
  });
}

export function toEntries(rows: EntryRow[]): PortalMoneyEntry[] {
  return rows.map((r) => ({
    id: r.entry_id,
    kind: r.kind,
    enrolmentId: r.enrolment_id,
    amountVnd: Number(r.amount_vnd),
    method: r.method,
    paidAt: r.paid_at === null ? null : new Date(r.paid_at),
    occurredOn: r.occurred_on,
    receiptNumber: r.receipt_number,
    receiptId: r.receipt_id,
  }));
}
