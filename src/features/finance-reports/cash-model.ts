// Cash collected, refunds, transfers and pauses per month and branch (issue #167). Pure: the
// service reads grouped figures (by tenant-local month) and this turns them into table rows.
// Definitions (docs/specs/02-customers-courses-tuition.md, Finance reports):
// - cash collected = payments not voided, by the day money was received (paid_at) in the tenant's
//   calendar month; a corrected payment counts once (its original is voided, the replacement
//   carries its own date); imported payments count, with method "other" when the file gave none;
// - refunds = approved refunds, by the day the money went back (paid_at);
// - transfers = the carried amount of each side (out at the old branch, in at the new one), by the
//   transfer date; carried money is not cash and is never added to cash collected;
// - pauses = pauses not cancelled: started and ended in the month by their dates, active when
//   their dates overlap the month.
import { PAYMENT_METHODS } from "@/db/schema";
import type { PaymentMethod } from "@/db/schema";
import { monthsBetween } from "./cash-params";

export type CashPaymentGroup = { branchId: string; month: string; method: PaymentMethod; count: number; amountVnd: number };
export type CashRefundGroup = { branchId: string; month: string; count: number; amountVnd: number };
export type CashTransferGroup = { branchId: string; month: string; direction: "out" | "in"; count: number; amountVnd: number };
export type CashPause = { branchId: string; startsOn: string; endsOn: string };

export type CashFigures = {
  byMethodVnd: Record<PaymentMethod, number>;
  collectedVnd: number;
  paymentCount: number;
  refundCount: number;
  refundVnd: number;
  /** Cash collected minus refunds paid back in the same period. */
  netVnd: number;
  transferOutCount: number;
  transferOutVnd: number;
  transferInCount: number;
  transferInVnd: number;
  pausesStarted: number;
  pausesEnded: number;
  /** Pauses whose dates overlap the month; null in the range total (a pause over several months would count twice). */
  pausesActive: number | null;
};

export type CashRow = CashFigures & {
  month: string;
  /** Null = every branch of the report, combined. */
  branchId: string | null;
  branchName: string;
};

export type CashReportModel = { rows: CashRow[]; total: CashFigures };

const empty = (): CashFigures => ({
  byMethodVnd: Object.fromEntries(PAYMENT_METHODS.map((m) => [m, 0])) as Record<PaymentMethod, number>,
  collectedVnd: 0,
  paymentCount: 0,
  refundCount: 0,
  refundVnd: 0,
  netVnd: 0,
  transferOutCount: 0,
  transferOutVnd: 0,
  transferInCount: 0,
  transferInVnd: 0,
  pausesStarted: 0,
  pausesEnded: 0,
  pausesActive: 0,
});

function add(into: CashFigures, x: CashFigures, activeToo: boolean) {
  for (const m of PAYMENT_METHODS) into.byMethodVnd[m] += x.byMethodVnd[m];
  into.collectedVnd += x.collectedVnd;
  into.paymentCount += x.paymentCount;
  into.refundCount += x.refundCount;
  into.refundVnd += x.refundVnd;
  into.netVnd += x.netVnd;
  into.transferOutCount += x.transferOutCount;
  into.transferOutVnd += x.transferOutVnd;
  into.transferInCount += x.transferInCount;
  into.transferInVnd += x.transferInVnd;
  into.pausesStarted += x.pausesStarted;
  into.pausesEnded += x.pausesEnded;
  if (activeToo && into.pausesActive !== null) into.pausesActive += x.pausesActive ?? 0;
}

/** Rows month by month (oldest first): one per branch, then the combined row when there is more than one branch; plus the range total. */
export function buildCashReport(input: {
  from: string;
  to: string;
  branches: { id: string; name: string }[];
  payments: CashPaymentGroup[];
  refunds: CashRefundGroup[];
  transfers: CashTransferGroup[];
  pauses: CashPause[];
}): CashReportModel {
  const months = monthsBetween(input.from, input.to);
  const cell = new Map<string, CashFigures>();
  const at = (branchId: string, month: string) => {
    const k = `${branchId}|${month}`;
    let f = cell.get(k);
    if (!f) cell.set(k, (f = empty()));
    return f;
  };
  for (const p of input.payments) {
    const f = at(p.branchId, p.month);
    f.byMethodVnd[p.method] += p.amountVnd;
    f.collectedVnd += p.amountVnd;
    f.paymentCount += p.count;
  }
  for (const r of input.refunds) {
    const f = at(r.branchId, r.month);
    f.refundCount += r.count;
    f.refundVnd += r.amountVnd;
  }
  for (const t of input.transfers) {
    const f = at(t.branchId, t.month);
    if (t.direction === "out") {
      f.transferOutCount += t.count;
      f.transferOutVnd += t.amountVnd;
    } else {
      f.transferInCount += t.count;
      f.transferInVnd += t.amountVnd;
    }
  }
  for (const p of input.pauses) {
    const started = p.startsOn.slice(0, 7);
    const ended = p.endsOn.slice(0, 7);
    if (started >= input.from && started <= input.to) at(p.branchId, started).pausesStarted += 1;
    if (ended >= input.from && ended <= input.to) at(p.branchId, ended).pausesEnded += 1;
    for (const m of months) if (started <= m && ended >= m) at(p.branchId, m).pausesActive = (at(p.branchId, m).pausesActive ?? 0) + 1;
  }
  const total = empty();
  total.pausesActive = null;
  const rows: CashRow[] = [];
  for (const month of months) {
    const combined = empty();
    for (const b of input.branches) {
      const f = at(b.id, month);
      f.netVnd = f.collectedVnd - f.refundVnd;
      rows.push({ ...f, month, branchId: b.id, branchName: b.name });
      add(combined, f, true);
    }
    add(total, combined, false);
    if (input.branches.length > 1) rows.push({ ...combined, month, branchId: null, branchName: "" });
  }
  return { rows, total };
}

