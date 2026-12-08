import { PAYMENT_METHODS } from "@/db";
import type { ReceiptLabels } from "./display";

/** The receipt's labels from the `receipt` and `payments` namespaces (all text from messages/vi.json). */
export function makeReceiptLabels(t: (key: string, values?: Record<string, string | number>) => string, tp: (key: string) => string): ReceiptLabels {
  return {
    title: t("title"),
    number: (number) => t("number", { number }),
    voidedMark: t("voidedMark"),
    voidedOn: (date) => t("voidedOn", { date }),
    voidReason: (reason) => t("voidReason", { reason }),
    voidedBy: (name) => t("voidedBy", { name }),
    branch: t("fields.branch"),
    date: t("fields.date"),
    student: t("fields.student"),
    course: t("fields.course"),
    amount: t("fields.amount"),
    amountInWords: t("fields.amountInWords"),
    method: t("fields.method"),
    recordedBy: t("fields.recordedBy"),
    balance: t("fields.balance"),
    methodNames: Object.fromEntries(PAYMENT_METHODS.map((m) => [m, tp(`methods.${m}`)])) as ReceiptLabels["methodNames"],
    balanceText: (state, amount) => t("balance", { state, amount }),
  };
}
