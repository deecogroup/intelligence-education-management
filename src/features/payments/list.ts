// The payment list of an enrolment as the screens show it (issue #86 AC6): plain serialisable
// items built on the server from listEnrolmentPayments(), with the day-of-payment in the tenant's
// time zone and whether the user may void or correct each payment. The money rules stay in the
// database; `canVoid` and `canCorrect` only decide whether the buttons are offered.
import type { PaymentMethod } from "@/db";
import { todayIn } from "@/lib/format/date";
import type { PermissionContext } from "@/lib/permissions/map";
import type { PaymentLine } from "@/modules/records";
import { canRecordPayment, canVoidPayment, type PaymentSettings } from "./service";

export type PaymentItem = {
  id: string;
  amountVnd: number;
  /** `other` only on payments from a payment-history import (#87 AC3). */
  method: PaymentMethod;
  /** Calendar date the money was received, in the tenant's time zone (`YYYY-MM-DD`). */
  paidOn: string;
  recordedByName: string | null;
  receiptId: string | null;
  receiptNumber: string | null;
  /** Payment from a payment-history import (#87): no receipt of ours, the file's number instead. */
  imported: boolean;
  externalReceiptNumber: string | null;
  note: string | null;
  voided: boolean;
  voidedOn: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  /** The payment this one replaces, with its receipt number for the link text. */
  corrects: { id: string; receiptNumber: string | null } | null;
  /** The payment that replaced this (voided) one. */
  correctedBy: { id: string; receiptNumber: string | null } | null;
  canVoid: boolean;
  /**
   * What the enrolment's paid amount would be after voiding this payment, when that is below zero
   * (a refund was approved against it, issue #121); null otherwise. The void dialog warns.
   */
  paidAfterVoidVnd: number | null;
  /** Void rights plus payments.record_roles: a correction records a new payment too (issue #86). */
  canCorrect: boolean;
};

/**
 * `paidVnd` is the enrolment's paid amount by the money rule (payments - approved refunds - ...);
 * pass it from the enrolment screen to warn before a void would make it negative.
 */
export function toPaymentItems(lines: readonly PaymentLine[], ctx: PermissionContext, settings: PaymentSettings, paidVnd: number | null = null): PaymentItem[] {
  const byId = new Map(lines.map((l) => [l.paymentId, l]));
  const link = (id: string | null) => (id === null ? null : { id, receiptNumber: byId.get(id)?.receiptNumber ?? byId.get(id)?.externalReceiptNumber ?? null });
  return lines.map((l) => {
    const canVoid = canVoidPayment(ctx, l, settings);
    return {
    id: l.paymentId,
    amountVnd: l.amountVnd,
    method: l.method,
    paidOn: todayIn(settings.timeZone, l.paidAt),
    recordedByName: l.recordedByName,
    receiptId: l.receiptId,
    receiptNumber: l.receiptNumber,
    imported: l.importJobId !== null,
    externalReceiptNumber: l.externalReceiptNumber,
    note: l.note,
    voided: l.voidedAt !== null,
    voidedOn: l.voidedAt ? todayIn(settings.timeZone, l.voidedAt) : null,
    voidedByName: l.voidedByName,
    voidReason: l.voidReason,
    corrects: link(l.correctsPaymentId),
    correctedBy: link(l.correctedByPaymentId),
    canVoid,
    paidAfterVoidVnd: canVoid && paidVnd !== null && paidVnd - l.amountVnd < 0 ? paidVnd - l.amountVnd : null,
    canCorrect: canVoid && canRecordPayment(ctx, l.branchId, settings),
    };
  });
}
