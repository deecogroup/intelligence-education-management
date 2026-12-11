"use client";

import { CheckCircle2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { parseVoidReason, VOID_REASON_MAX } from "@/features/payments/form";
import type { PaymentVoidedResult } from "@/features/payments/service";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { refreshStudentPagesAction, voidPaymentAction } from "./actions";

// Void a payment dialog (issue #86 AC1): a required reason (at most 500 characters) and a
// confirmation. The payment stays in the list, struck through. A sales user's refusal (not their
// own payment, or not recorded today) is explained in the dialog instead of a generic 403 page.

export function ReasonField({ id, value, onChange, error, label, hint }: { id: string; value: string; onChange: (v: string) => void; error: string | null; label: string; hint: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        rows={3}
        maxLength={VOID_REASON_MAX}
        required
        className="min-h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : `${id}-hint`}
        data-testid="void-reason"
      />
      {error ? (
        <p className="text-sm text-destructive" id={`${id}-error`}>
          {error}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function VoidPaymentDialog({ paymentId, amountVnd, paidOn, paidAfterVoidVnd = null }: { paymentId: string; amountVnd: number; paidOn: string; paidAfterVoidVnd?: number | null }) {
  const t = useTranslations("payments.voidDialog");
  const te = useTranslations("errors");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [formError, setFormError] = useState<AppError | null>(null);
  const [done, setDone] = useState(false);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    // The list is refreshed when the success message is closed: the payment's buttons (and this
    // dialog with them) leave the list once it is voided, so refreshing earlier would remove the message.
    if (!next && done) startTransition(async () => {
      await refreshStudentPagesAction();
    });
    if (next) {
      setReason("");
      setReasonError(null);
      setFormError(null);
      setDone(false);
    }
    setOpen(next);
  }

  function submit() {
    if (inFlight.current) return;
    const parsed = parseVoidReason(reason);
    if (!parsed.ok) {
      setReasonError(te(parsed.code));
      return;
    }
    inFlight.current = true;
    setFormError(null);
    startTransition(async () => {
      let result: Result<PaymentVoidedResult>;
      try {
        result = await voidPaymentAction({ paymentId, reason: parsed.reason });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setDone(true);
        return;
      }
      const code = result.error.fields?.reason;
      if (code) setReasonError(te(code as never));
      else setFormError(result.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" onClick={() => openChange(true)} data-testid="void-payment">
        {t("title")}
      </Button>
      <DialogContent className="sm:max-w-lg" data-testid="void-payment-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{done ? t("doneTitle") : t("title")}</DialogTitle>
          <DialogDescription className="tabular-nums">{t("description", { amount: formatVnd(amountVnd), date: formatDate(paidOn) })}</DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="flex flex-col gap-3" role="status" data-testid="void-payment-done">
            <p className="flex items-start gap-2 font-medium">
              <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
              <span>{t("done")}</span>
            </p>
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
              submit();
            }}
          >
            <p className="text-sm text-muted-foreground">{t("intro")}</p>
            {paidAfterVoidVnd !== null ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm tabular-nums" role="alert" data-testid="void-payment-negative-warning">
                {t("negativeWarning", { paid: formatVnd(paidAfterVoidVnd) })}
              </p>
            ) : null}
            <ReasonField
              id={`${ids}-reason`}
              value={reason}
              onChange={(v) => {
                setReason(v);
                setReasonError(null);
              }}
              error={reasonError}
              label={t("reason")}
              hint={t("reasonHint")}
            />
            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="void-payment-error">
                {formError.code === "auth.forbidden" ? t("forbidden") : te(formError.code as never)}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {t("dismiss")}
              </Button>
              <Button type="submit" variant="destructive" className="h-touch md:h-10" disabled={pending} data-testid="void-payment-confirm">
                {pending ? t("submitting") : t("submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
