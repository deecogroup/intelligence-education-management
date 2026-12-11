"use client";

import { CheckCircle2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseDisplayDate, toDisplayDate } from "@/features/payment-schedules/form";
import { cleanNote, noteLength } from "@/features/payments/form";
import { REFUND_METHOD_OPTIONS, REFUND_TEXT_MAX, type RefundMethodOption } from "@/features/refunds/form";
import type { RefundDecided } from "@/features/refunds/service";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { decideRefundAction, refreshStudentPagesAction } from "../../../actions";
import { messageValues } from "../../../payment-fields";

// Approve (record) or reject a requested refund (issue #121 AC2). Approving needs the method and
// the date the money goes back, prefilled from the request; rejecting needs a reason. The person
// who asked for the refund can only reject it (withdraw) unless the center allows self-approval.

export function DecideRefundDialog({
  refundId,
  approve,
  amountVnd,
  endsEnrolment,
  method: requestedMethod,
  paidOn: requestedPaidOn,
  today,
}: {
  refundId: string;
  approve: boolean;
  amountVnd: number;
  endsEnrolment: boolean;
  method: string | null;
  paidOn: string | null;
  today: string;
}) {
  const t = useTranslations("refunds");
  const td = useTranslations("refunds.decide");
  const te = useTranslations("errors");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [method, setMethod] = useState<RefundMethodOption | "">("");
  const [paidOn, setPaidOn] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"method" | "paidOn" | "note", string>>>({});
  const [formError, setFormError] = useState<AppError | null>(null);
  const [done, setDone] = useState<RefundDecided | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    // Refresh when the success message is closed: the buttons leave the list once decided.
    if (!next && done) startTransition(async () => {
      await refreshStudentPagesAction();
    });
    if (next) {
      setMethod((REFUND_METHOD_OPTIONS as readonly string[]).includes(requestedMethod ?? "") ? (requestedMethod as RefundMethodOption) : "");
      setPaidOn(toDisplayDate(requestedPaidOn ?? today));
      setNote("");
      setErrors({});
      setFormError(null);
      setDone(null);
    }
    setOpen(next);
  }

  function submit() {
    if (inFlight.current) return;
    const errs: typeof errors = {};
    let paidIso: string | null = null;
    const cleaned = cleanNote(note);
    if (approve) {
      if (method === "") errs.method = te("validation.required");
      paidIso = parseDisplayDate(paidOn);
      if (paidIso === null) errs.paidOn = te(paidOn.trim() === "" ? "validation.required" : "refunds.invalid_date");
      else if (paidIso > today) errs.paidOn = te("refunds.date_in_future");
    } else if (cleaned === null) errs.note = te("refunds.note_required");
    if (cleaned !== null && noteLength(cleaned) > REFUND_TEXT_MAX) errs.note = te("validation.too_long");
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    inFlight.current = true;
    setErrors({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<RefundDecided>;
      try {
        result = await decideRefundAction({ refundId, approve, method: approve ? (method as RefundMethodOption) : null, paidOn: approve ? paidIso : null, note: cleaned });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setDone(result.data);
        return;
      }
      const f = result.error.fields;
      if (f && (f.method || f.paidOn || f.note)) {
        setErrors({ method: f.method ? te(f.method as never) : undefined, paidOn: f.paidOn ? te(f.paidOn as never) : undefined, note: f.note ? te(f.note as never) : undefined });
        return;
      }
      setFormError(result.error);
    });
  }

  const testId = approve ? "approve" : "reject";
  const amount = formatVnd(amountVnd);
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" variant={approve ? "default" : "outline"} size="sm" className="h-touch md:h-9" onClick={() => openChange(true)} data-testid={`${testId}-refund`}>
        {approve ? td("approve") : td("reject")}
      </Button>
      <DialogContent className="sm:max-w-lg" data-testid={`${testId}-refund-dialog`} onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{approve ? td("approveTitle") : td("rejectTitle")}</DialogTitle>
          <DialogDescription className="tabular-nums">{approve ? td("approveIntro", { amount, ends: String(endsEnrolment) }) : td("rejectIntro", { amount })}</DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="flex flex-col gap-3" role="status" data-testid="decide-refund-done">
            <p className="flex items-start gap-2 font-medium">
              <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
              <span>{done.status === "approved" ? td("doneApproved") : td("doneRejected")}</span>
            </p>
            <DialogFooter>
              <Button type="button" className="h-touch md:h-10" onClick={() => openChange(false)}>
                {td("close")}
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
            {approve ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-method`}>{td("method")}</Label>
                  <Select value={method} onValueChange={(v) => setMethod(v as RefundMethodOption)}>
                    <SelectTrigger id={`${ids}-method`} aria-invalid={errors.method ? true : undefined} data-testid="decide-refund-method">
                      <SelectValue placeholder={t("form.methodPlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {REFUND_METHOD_OPTIONS.map((m) => (
                        <SelectItem key={m} value={m}>
                          {t(`methods.${m}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {errors.method ? <p className="text-sm text-destructive">{errors.method}</p> : null}
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-paidOn`}>{td("paidOn")}</Label>
                  <Input
                    id={`${ids}-paidOn`}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder={t("form.datePlaceholder")}
                    value={paidOn}
                    onChange={(e) => setPaidOn(e.target.value)}
                    aria-invalid={errors.paidOn ? true : undefined}
                    data-testid="decide-refund-paid-on"
                  />
                  {errors.paidOn ? <p className="text-sm text-destructive">{errors.paidOn}</p> : null}
                </div>
              </>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-note`}>{approve ? td("noteOptional") : td("rejectReason")}</Label>
              <Textarea id={`${ids}-note`} rows={3} maxLength={REFUND_TEXT_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={errors.note ? true : undefined} data-testid="decide-refund-note" />
              {errors.note ? <p className="text-sm text-destructive">{errors.note}</p> : <p className="text-xs text-muted-foreground">{td("noteHint")}</p>}
            </div>
            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="decide-refund-error">
                {formError.code === "auth.forbidden" ? td("forbidden") : te(formError.code as never, messageValues(formError.meta) as never)}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {td("dismiss")}
              </Button>
              <Button type="submit" variant={approve ? "default" : "destructive"} className="h-touch md:h-10" disabled={pending} data-testid="decide-refund-confirm">
                {pending ? td("submitting") : approve ? td("confirmApprove") : td("confirmReject")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
