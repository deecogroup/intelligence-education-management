"use client";

import { CheckCircle2Icon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { parseDisplayDate, toDisplayDate } from "@/features/payment-schedules/form";
import {
  balanceState,
  correctionChanged,
  needsNote,
  newIdempotencyKey,
  parsePaymentDraft,
  parseVoidReason,
  type PaymentDraft,
  type PaymentField,
  type PaymentFieldErrors,
} from "@/features/payments/form";
import type { PaymentItem } from "@/features/payments/list";
import type { PaymentCorrected } from "@/features/payments/service";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { correctPaymentAction, refreshStudentPagesAction } from "./actions";
import { messageValues, PaymentFields } from "./payment-fields";
import { ReasonField } from "./void-payment-dialog";

// Correct a payment dialog (issue #86 AC2): the original's amount, method, date and note are
// pre-filled, with a required reason. Saving voids the original and records the corrected payment
// with a new receipt in one database call. As in the record dialog (#84): one idempotency key per
// opening, an amount above the balance asks for confirmation and resends with the same key, and
// the backdate note rule applies only when the date changed (the database checks it again).

type Confirm = { balanceVnd: number; creditVnd: number };

export function CorrectPaymentDialog({ payment, today, backdateNoteDays }: { payment: PaymentItem; today: string; backdateNoteDays: number }) {
  const t = useTranslations("payments");
  const tc = useTranslations("payments.correctDialog");
  const te = useTranslations("errors");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [key, setKey] = useState("");
  // An imported payment of unknown method ("other", #87 AC3) is corrected to a real method.
  const initial = (): PaymentDraft => ({ amount: String(payment.amountVnd), method: payment.method === "other" ? "" : payment.method, paidOn: toDisplayDate(payment.paidOn), note: payment.note ?? "" });
  const [draft, setDraft] = useState<PaymentDraft>(initial);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [fields, setFields] = useState<PaymentFieldErrors>({});
  const [formError, setFormError] = useState<AppError | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [done, setDone] = useState<PaymentCorrected | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    // The list is refreshed when the success message is closed: the payment's buttons (and this
    // dialog with them) leave the list once it is voided, so refreshing earlier would remove the message.
    if (!next && done) startTransition(async () => {
      await refreshStudentPagesAction();
    });
    if (next) {
      setKey(newIdempotencyKey());
      setDraft(initial());
      setReason("");
      setReasonError(null);
      setFields({});
      setFormError(null);
      setConfirm(null);
      setDone(null);
    }
    setOpen(next);
  }

  function update(patch: Partial<PaymentDraft>) {
    setDraft((d) => ({ ...d, ...patch }));
    setFields((f) => {
      const next = { ...f };
      for (const k of Object.keys(patch) as PaymentField[]) delete next[k];
      return next;
    });
    setFormError(null);
    setConfirm(null);
  }

  const paidOnIso = parseDisplayDate(draft.paidOn);
  const dateChanged = paidOnIso !== payment.paidOn;
  // The note rule applies only to a changed date (the original date was checked when recorded).
  const noteRule = dateChanged ? backdateNoteDays : Number.MAX_SAFE_INTEGER;
  const noteRequired = dateChanged && paidOnIso !== null && paidOnIso <= today && needsNote(paidOnIso, today, backdateNoteDays);

  function save(allowOverpayment: boolean) {
    if (inFlight.current) return;
    const why = parseVoidReason(reason);
    const parsed = parsePaymentDraft(draft, { today, backdateNoteDays: noteRule });
    if (!why.ok) setReasonError(te(why.code));
    if (!parsed.ok) {
      setFields(parsed.fields);
      setConfirm(null);
    }
    if (!why.ok || !parsed.ok) return;
    if (!correctionChanged(payment, parsed)) {
      setFormError({ code: "payments.correction_unchanged" });
      return;
    }
    inFlight.current = true;
    setFields({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<PaymentCorrected>;
      try {
        result = await correctPaymentAction({
          paymentId: payment.id,
          reason: why.reason,
          amountVnd: parsed.amountVnd,
          method: parsed.method,
          paidOn: parsed.paidOn,
          note: parsed.note,
          allowOverpayment,
          idempotencyKey: key,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setConfirm(null);
        setDone(result.data);
        return;
      }
      const error = result.error;
      if (error.code === "payments.overpayment" && typeof error.meta?.balanceVnd === "number" && typeof error.meta?.creditVnd === "number") {
        setConfirm({ balanceVnd: error.meta.balanceVnd, creditVnd: error.meta.creditVnd });
        return;
      }
      setConfirm(null);
      if (error.fields && Object.keys(error.fields).length > 0) {
        const next: PaymentFieldErrors = {};
        for (const [k, code] of Object.entries(error.fields)) {
          if (k === "reason") setReasonError(te(code as never));
          else if (k === "amount" || k === "method" || k === "paidOn" || k === "note") next[k] = { code, meta: k === "note" ? error.meta : undefined };
        }
        setFields(next);
        if (Object.keys(next).length > 0 || error.fields.reason) return;
      }
      setFormError(error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" onClick={() => openChange(true)} data-testid="correct-payment">
        {tc("title")}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="correct-payment-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{done ? tc("doneTitle") : tc("title")}</DialogTitle>
          <DialogDescription className="tabular-nums">{tc("description", { amount: formatVnd(payment.amountVnd), date: formatDate(payment.paidOn) })}</DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col gap-3" role="status" data-testid="correct-payment-done">
            <p className="flex items-center gap-2 font-medium">
              <CheckCircle2Icon aria-hidden className="size-5 shrink-0" />
              <span className="tabular-nums" data-testid="receipt-number">
                {tc("newReceipt", { number: done.receiptNumber })}
              </span>
            </p>
            <p className="text-sm tabular-nums" data-testid="balance-after">
              {t("balanceAfter", { state: balanceState(done.balanceVnd), amount: formatVnd(done.balanceVnd === null ? null : Math.abs(done.balanceVnd)) })}
            </p>
            <Link
              href={`/staff/receipts/${done.receiptId}`}
              className="inline-flex min-h-touch items-center self-start text-sm font-medium text-primary-text underline-offset-4 hover:underline md:min-h-0"
              data-testid="receipt-link"
            >
              {t("viewReceipt")}
            </Link>
            {done.replayed ? <p className="text-sm text-muted-foreground">{t("replayed")}</p> : null}
            <DialogFooter>
              <Button type="button" className="h-touch md:h-10" onClick={() => openChange(false)}>
                {t("close")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save(false);
            }}
          >
            <p className="text-sm text-muted-foreground">{tc("intro")}</p>
            <PaymentFields ids={ids} draft={draft} fields={fields} onChange={update} noteRequired={noteRequired} backdateNoteDays={backdateNoteDays} />
            <ReasonField
              id={`${ids}-reason`}
              value={reason}
              onChange={(v) => {
                setReason(v);
                setReasonError(null);
                setFormError(null);
              }}
              error={reasonError}
              label={tc("reason")}
              hint={tc("reasonHint")}
            />

            {confirm ? (
              <div className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="alert" data-testid="overpayment-confirm">
                <p className="font-semibold">{t("confirmTitle")}</p>
                <p className="tabular-nums">{te("payments.overpayment", messageValues({ balanceVnd: confirm.balanceVnd, creditVnd: confirm.creditVnd }))}</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="button" className="h-touch md:h-10" disabled={pending} onClick={() => save(true)} data-testid="correct-payment-confirm-overpayment">
                    {t("confirm")}
                  </Button>
                  <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setConfirm(null)}>
                    {t("back")}
                  </Button>
                </div>
              </div>
            ) : null}

            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="correct-payment-error">
                {formError.code === "auth.forbidden" ? tc("forbidden") : te(formError.code as never, messageValues(formError.meta) as never)}
              </p>
            ) : null}

            {!confirm ? (
              <DialogFooter>
                <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                  {tc("dismiss")}
                </Button>
                <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="correct-payment-save">
                  {pending ? tc("submitting") : tc("submit")}
                </Button>
              </DialogFooter>
            ) : null}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
