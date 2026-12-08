"use client";

import { CheckCircle2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toDisplayDate, parseDisplayDate } from "@/features/payment-schedules/form";
import {
  balanceState,
  needsNote,
  newIdempotencyKey,
  parsePaymentDraft,
  PAYMENT_METHOD_OPTIONS,
  PAYMENT_NOTE_MAX,
  type PaymentDraft,
  type PaymentField,
  type PaymentFieldErrors,
  type PaymentMethodOption,
} from "@/features/payments/form";
import type { PaymentRecorded } from "@/features/payments/service";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd, parseVnd } from "@/lib/format/money";
import { recordPaymentAction } from "./actions";

// Record a payment dialog (issue #84), opened from the enrolment's page and from the payments
// section of the student profile. Desktop-first, one column at 375 px. The idempotency key is made
// once per opening (AC7): a double click or a resend after a lost answer replays the first
// payment, and the save button is disabled while a save is pending. A payment larger than the
// balance asks for confirmation and resends with the same key (AC2). The server checks it all again.

type Confirm = { balanceVnd: number; creditVnd: number };

/** Meta figures ending in `Vnd` are formatted as money for the message (`balanceVnd` → `{balance}`). */
function messageValues(meta: Record<string, string | number> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (k.endsWith("Vnd") && typeof v === "number") out[k.slice(0, -3)] = formatVnd(k === "balanceVnd" ? Math.max(0, v) : v);
    else out[k] = v;
  }
  return out;
}

export function RecordPaymentDialog({
  enrolmentId,
  courseName,
  enrolmentStatus,
  today,
  backdateNoteDays,
  size = "default",
}: {
  enrolmentId: string;
  courseName: string;
  enrolmentStatus: string;
  /** Today's calendar date in the tenant's time zone (`YYYY-MM-DD`). */
  today: string;
  /** payments.backdate_note_days. */
  backdateNoteDays: number;
  size?: "default" | "sm";
}) {
  const t = useTranslations("payments");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [key, setKey] = useState("");
  const emptyDraft = (): PaymentDraft => ({ amount: "", method: "", paidOn: toDisplayDate(today), note: "" });
  const [draft, setDraft] = useState<PaymentDraft>(emptyDraft);
  const [fields, setFields] = useState<PaymentFieldErrors>({});
  const [formError, setFormError] = useState<AppError | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [done, setDone] = useState<PaymentRecorded | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      // AC7: one key per opening of the dialog.
      setKey(newIdempotencyKey());
      setDraft(emptyDraft());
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

  function save(allowOverpayment: boolean) {
    if (inFlight.current) return;
    const parsed = parsePaymentDraft(draft, { today, backdateNoteDays });
    if (!parsed.ok) {
      setFields(parsed.fields);
      setConfirm(null);
      return;
    }
    inFlight.current = true;
    setFields({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<PaymentRecorded>;
      try {
        result = await recordPaymentAction({
          enrolmentId,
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
        router.refresh();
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
          if (k === "amount" || k === "method" || k === "paidOn" || k === "note") next[k] = { code, meta: k === "note" ? error.meta : undefined };
        }
        if (Object.keys(next).length > 0) {
          setFields(next);
          return;
        }
      }
      setFormError(error);
    });
  }

  const paidOnIso = parseDisplayDate(draft.paidOn);
  const noteRequired = paidOnIso !== null && paidOnIso <= today && needsNote(paidOnIso, today, backdateNoteDays);
  const amountPreview = draft.amount.trim() === "" ? null : parseVnd(draft.amount);
  const fieldId = (f: PaymentField) => `${ids}-${f}`;
  const invalid = (f: PaymentField) => (fields[f] ? { "aria-invalid": true as const, "aria-describedby": `${fieldId(f)}-error` } : {});
  const fieldError = (f: PaymentField) =>
    fields[f] ? (
      <p className="text-sm text-destructive" id={`${fieldId(f)}-error`}>
        {te(fields[f]!.code as never, (fields[f]!.meta ?? {}) as never)}
      </p>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" size={size} className={size === "sm" ? "h-touch md:h-9" : "h-touch md:h-10"} onClick={() => openChange(true)} data-testid="record-payment">
        {t("record")}
      </Button>
      <DialogContent className="sm:max-w-lg" data-testid="record-payment-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{done ? t("doneTitle") : t("record")}</DialogTitle>
          <DialogDescription>{done ? courseName : t("recordFor", { course: courseName })}</DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col gap-3" role="status" data-testid="record-payment-done">
            <p className="flex items-center gap-2 font-medium">
              <CheckCircle2Icon aria-hidden className="size-5 shrink-0" />
              <span className="tabular-nums" data-testid="receipt-number">
                {t("receipt", { number: done.receiptNumber })}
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
            <p className="text-sm text-muted-foreground">{t("intro")}</p>
            {enrolmentStatus !== "active" ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="record-payment-inactive">
                {t("notActive", { status: enrolmentStatus })}
              </p>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("amount")}>{t("fields.amount")}</Label>
              <Input
                id={fieldId("amount")}
                inputMode="numeric"
                autoComplete="off"
                placeholder={t("fields.amountHint")}
                value={draft.amount}
                onChange={(e) => update({ amount: e.target.value })}
                {...invalid("amount")}
              />
              {amountPreview !== null && amountPreview > 0 && !fields.amount ? (
                <p className="text-xs text-muted-foreground tabular-nums" data-testid="amount-preview">
                  {formatVnd(amountPreview)}
                </p>
              ) : null}
              {fieldError("amount")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("method")}>{t("fields.method")}</Label>
              <Select value={draft.method} onValueChange={(v) => update({ method: v as PaymentMethodOption })}>
                <SelectTrigger id={fieldId("method")} {...invalid("method")}>
                  <SelectValue placeholder={t("fields.methodPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {PAYMENT_METHOD_OPTIONS.map((m) => (
                    <SelectItem key={m} value={m}>
                      {t(`methods.${m}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("method")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("paidOn")}>{t("fields.paidOn")}</Label>
              <Input
                id={fieldId("paidOn")}
                inputMode="numeric"
                autoComplete="off"
                placeholder={t("fields.datePlaceholder")}
                value={draft.paidOn}
                onChange={(e) => update({ paidOn: e.target.value })}
                {...invalid("paidOn")}
              />
              {fieldError("paidOn")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("note")}>{noteRequired ? t("fields.note") : t("fields.noteOptional")}</Label>
              <textarea
                id={fieldId("note")}
                rows={2}
                maxLength={PAYMENT_NOTE_MAX}
                className="min-h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:text-sm"
                value={draft.note}
                onChange={(e) => update({ note: e.target.value })}
                {...invalid("note")}
              />
              {noteRequired && !fields.note ? <p className="text-xs text-muted-foreground">{t("fields.noteRequiredHint", { days: backdateNoteDays })}</p> : null}
              {fieldError("note")}
            </div>

            {confirm ? (
              <div className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="alert" data-testid="overpayment-confirm">
                <p className="font-semibold">{t("confirmTitle")}</p>
                <p className="tabular-nums">{te("payments.overpayment", messageValues({ balanceVnd: confirm.balanceVnd, creditVnd: confirm.creditVnd }))}</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="button" className="h-touch md:h-10" disabled={pending} onClick={() => save(true)}>
                    {t("confirm")}
                  </Button>
                  <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setConfirm(null)}>
                    {t("back")}
                  </Button>
                </div>
              </div>
            ) : null}

            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="record-payment-error">
                {te(formError.code as never, messageValues(formError.meta) as never)}
              </p>
            ) : null}

            {!confirm ? (
              <DialogFooter>
                <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                  {t("cancel")}
                </Button>
                <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="record-payment-save">
                  {pending ? t("saving") : t("save")}
                </Button>
              </DialogFooter>
            ) : null}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
