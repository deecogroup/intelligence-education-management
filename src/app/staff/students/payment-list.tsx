"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import type { PaymentItem } from "@/features/payments/list";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { CorrectPaymentDialog } from "./correct-payment-dialog";
import { VoidPaymentDialog } from "./void-payment-dialog";

// The payments of an enrolment (issue #86 AC6): amount, method, paid date, recorded by, receipt
// link and note. A voided payment is struck through with its reason behind a button, so the reason
// shows on hover (tooltip) and on tap or keyboard (the button toggles the text), plus links to
// the payment that replaced it or that it replaces. Rendered only for users who may read tuition.

function VoidReason({ item }: { item: PaymentItem }) {
  const t = useTranslations("payments.list");
  const [shown, setShown] = useState(false);
  const reason = item.voidReason ?? "";
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        className="inline-flex min-h-touch items-center self-start text-sm font-medium text-primary-text underline-offset-4 hover:underline md:min-h-0"
        aria-expanded={shown}
        aria-controls={`void-reason-${item.id}`}
        title={reason}
        onClick={() => setShown((s) => !s)}
        data-testid="payment-reason-toggle"
      >
        {shown ? t("hideReason") : t("showReason")}
      </button>
      {shown ? (
        <p id={`void-reason-${item.id}`} className="rounded-md bg-muted p-2 text-sm break-words" data-testid="payment-void-reason">
          {t("reason", { reason })}
        </p>
      ) : null}
    </div>
  );
}

export function PaymentList({ items, today, backdateNoteDays, testId = "payment-list" }: { items: PaymentItem[]; today: string; backdateNoteDays: number; testId?: string }) {
  const t = useTranslations("payments");
  const tl = useTranslations("payments.list");
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid={`${testId}-empty`}>
        {tl("empty")}
      </p>
    );
  }
  const anchor = "inline-flex min-h-touch items-center text-sm text-primary-text underline-offset-4 hover:underline md:min-h-0";
  return (
    <ul className="flex flex-col gap-3" data-testid={testId}>
      {items.map((p) => (
        <li key={p.id} id={`payment-${p.id}`} className="flex scroll-mt-20 flex-col gap-2 rounded-lg border p-3" data-testid="payment-item" data-voided={p.voided ? "true" : "false"}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={p.voided ? "font-semibold tabular-nums line-through text-muted-foreground" : "font-semibold tabular-nums"} data-testid="payment-amount">
              {formatVnd(p.amountVnd)}
            </span>
            <span className="text-sm text-muted-foreground tabular-nums">
              {t(`methods.${p.method}`)} · {formatDate(p.paidOn)}
            </span>
            {p.imported ? <Badge variant="outline" data-testid="payment-imported-mark">{tl("importedMark")}</Badge> : null}
            {p.voided ? <Badge variant="secondary">{tl("voidedMark")}</Badge> : null}
          </div>
          <p className="text-sm text-muted-foreground">{tl("recordedBy", { name: p.recordedByName ?? "—" })}</p>
          {p.note ? <p className="text-sm break-words">{tl("note", { note: p.note })}</p> : null}
          {p.receiptId && p.receiptNumber ? (
            <Link href={`/staff/receipts/${p.receiptId}`} className={`${anchor} self-start tabular-nums`} data-testid="payment-receipt-link">
              {tl("viewReceipt", { number: p.receiptNumber })}
            </Link>
          ) : null}
          {p.imported && p.externalReceiptNumber ? (
            <p className="text-sm text-muted-foreground tabular-nums" data-testid="payment-external-receipt">
              {tl("externalReceipt", { number: p.externalReceiptNumber })}
            </p>
          ) : null}
          {p.corrects ? (
            <a href={`#payment-${p.corrects.id}`} className={`${anchor} self-start`} data-testid="payment-corrects-link">
              {tl("corrects", { number: p.corrects.receiptNumber ?? "—" })}
            </a>
          ) : null}
          {p.voided ? (
            <>
              <p className="text-sm text-muted-foreground tabular-nums">
                {tl("voidedOn", { date: formatDate(p.voidedOn) })}
                {p.voidedByName ? ` ${tl("voidedBy", { name: p.voidedByName })}` : ""}
              </p>
              <VoidReason item={p} />
              {p.correctedBy ? (
                <a href={`#payment-${p.correctedBy.id}`} className={`${anchor} self-start`} data-testid="payment-corrected-by-link">
                  {tl("correctedBy", { number: p.correctedBy.receiptNumber ?? "—" })}
                </a>
              ) : null}
            </>
          ) : null}
          {p.canVoid || p.canCorrect ? (
            <div className="flex flex-wrap gap-2">
              {p.canCorrect ? <CorrectPaymentDialog payment={p} today={today} backdateNoteDays={backdateNoteDays} /> : null}
              {p.canVoid ? <VoidPaymentDialog paymentId={p.id} amountVnd={p.amountVnd} paidOn={p.paidOn} paidAfterVoidVnd={p.paidAfterVoidVnd} /> : null}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
