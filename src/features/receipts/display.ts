import type { PaymentMethod } from "@/db";
import { formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { vndInWords } from "@/lib/format/words";
import type { ReceiptView } from "@/modules/records";

// What a receipt shows (issue #85 AC2, AC4), as ready-to-draw text. The screen, the A5 print page
// and the PDF all use this one model, so they cannot drift apart. Labels come from the i18n
// files (`receipt` namespace) through ReceiptLabels; this file has no user-facing text.

export type ReceiptLabels = {
  title: string;
  number: (number: string) => string;
  voidedMark: string;
  voidedOn: (date: string) => string;
  voidReason: (reason: string) => string;
  voidedBy: (name: string) => string;
  branch: string;
  date: string;
  student: string;
  course: string;
  amount: string;
  amountInWords: string;
  method: string;
  recordedBy: string;
  balance: string;
  methodNames: Record<PaymentMethod, string>;
  /** The balance sentence for `balanceState` and the positive amount, e.g. "Còn phải đóng: 1.000.000 ₫". */
  balanceText: (state: "credit" | "settled" | "due" | "none", amount: string) => string;
};

export type ReceiptDisplay = {
  title: string;
  centerName: string;
  branchName: string;
  branchAddress: string | null;
  number: string;
  numberText: string;
  voided: { mark: string; lines: string[] } | null;
  amount: { label: string; figures: string; wordsLabel: string; words: string };
  rows: { key: string; label: string; value: string }[];
};

const nfc = (s: string) => s.normalize("NFC");

/** First letter in capitals: "một triệu đồng" -> "Một triệu đồng". */
export function capitalizeFirst(text: string): string {
  const first = [...text][0];
  return first ? first.toLocaleUpperCase("vi") + text.slice(first.length) : text;
}

export function receiptBalanceState(balance: number | null): "credit" | "settled" | "due" | "none" {
  return balance === null ? "none" : balance < 0 ? "credit" : balance === 0 ? "settled" : "due";
}

/** `dd/MM/yyyy` in the tenant's time zone. */
const dateOnly = (d: Date, tz: string) => formatDateTime(d, tz).slice(0, 10);

export type ReceiptDisplayOptions = {
  /** Leave out the "Người ghi nhận" line (the portal copy shows no staff name, defaults row 121). Default true. */
  showRecordedBy?: boolean;
};

export function receiptDisplay(view: ReceiptView, labels: ReceiptLabels, options: ReceiptDisplayOptions = {}): ReceiptDisplay {
  const tz = view.center.timeZone;
  const state = receiptBalanceState(view.balanceVnd);
  const rows = [
    { key: "branch", label: labels.branch, value: view.branch.name },
    { key: "date", label: labels.date, value: dateOnly(view.paidAt, tz) },
    { key: "student", label: labels.student, value: `${view.student.fullName} (${view.student.code})` },
    { key: "course", label: labels.course, value: view.course.level ? `${view.course.name} – ${view.course.level}` : view.course.name },
    { key: "method", label: labels.method, value: labels.methodNames[view.method] },
    ...(options.showRecordedBy === false ? [] : [{ key: "recordedBy", label: labels.recordedBy, value: view.recordedBy.fullName ?? "—" }]),
    {
      key: "balance",
      label: labels.balance,
      value: labels.balanceText(state, formatVnd(view.balanceVnd === null ? null : Math.abs(view.balanceVnd))),
    },
  ].map((r) => ({ ...r, label: nfc(r.label), value: nfc(r.value) }));
  const voided = view.voided;
  return {
    title: nfc(labels.title),
    centerName: nfc(view.center.name),
    branchName: nfc(view.branch.name),
    branchAddress: view.branch.address ? nfc(view.branch.address) : null,
    number: view.receiptNumber,
    numberText: nfc(labels.number(view.receiptNumber)),
    voided: voided
      ? {
          mark: nfc(labels.voidedMark),
          lines: [
            labels.voidedOn(dateOnly(voided.at, tz)),
            ...(voided.reason ? [labels.voidReason(voided.reason)] : []),
            ...(voided.byName ? [labels.voidedBy(voided.byName)] : []),
          ].map(nfc),
        }
      : null,
    amount: {
      label: nfc(labels.amount),
      figures: formatVnd(view.amountVnd),
      wordsLabel: nfc(labels.amountInWords),
      words: nfc(capitalizeFirst(vndInWords(view.amountVnd))),
    },
    rows,
  };
}
