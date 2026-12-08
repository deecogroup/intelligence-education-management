"use client";

import { CheckCircle2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseDisplayDate, toDisplayAmount, toDisplayDate } from "@/features/payment-schedules/form";
import { balanceState } from "@/features/payments/form";
import {
  differsFromProposal,
  newIdempotencyKey,
  parseRefundDraft,
  REFUND_METHOD_OPTIONS,
  REFUND_TEXT_MAX,
  type RefundDraft,
  type RefundField,
  type RefundFieldErrors,
  type RefundMethodOption,
} from "@/features/refunds/form";
import type { RefundRequested } from "@/features/refunds/service";
import type { RefundSuggestion } from "@/modules/records/refunds";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd, parseVnd } from "@/lib/format/money";
import { messageValues } from "../../../payment-fields";
import { refundProposalAction, requestRefundAction } from "../../../actions";

// Request (or record) a refund of an enrolment (issue #121 AC1, AC2, AC5). The form is prefilled
// from the proposal (unused sessions x price per session, rounded per the center's rule); every
// figure can be changed, and the reason is always required. Sales may only request; where the
// center needs no approval, a recording role records at once (method and date are then required).
// One idempotency key per opening of the dialog: a double click or a resend replays the first
// request. Desktop-first, one column at 375 px. The server checks it all again.

type Kind = "end" | "partial";

export function RequestRefundDialog({
  enrolmentId,
  courseName,
  enrolmentActive,
  hasSessions,
  proposal: initialProposal,
  recordsAtOnce,
  today,
}: {
  enrolmentId: string;
  courseName: string;
  enrolmentActive: boolean;
  hasSessions: boolean;
  proposal: RefundSuggestion | null;
  recordsAtOnce: boolean;
  /** Today's calendar date in the tenant's time zone (`YYYY-MM-DD`). */
  today: string;
}) {
  const t = useTranslations("refunds");
  const tf = useTranslations("refunds.form");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [key, setKey] = useState("");
  const [proposal, setProposal] = useState<RefundSuggestion | null>(initialProposal);
  const [kind, setKind] = useState<Kind>(enrolmentActive ? "end" : "partial");
  const draftFrom = (p: RefundSuggestion | null): RefundDraft => ({
    endsEnrolment: enrolmentActive,
    effectiveOn: toDisplayDate(today),
    sessions: p?.sessionsLeft != null ? String(p.sessionsLeft) : "",
    released: p ? toDisplayAmount(p.releasedVnd) : "",
    amount: p ? toDisplayAmount(p.amountVnd) : "",
    method: "",
    paidOn: recordsAtOnce ? toDisplayDate(today) : "",
    reason: "",
  });
  const [draft, setDraft] = useState<RefundDraft>(() => draftFrom(initialProposal));
  const [fields, setFields] = useState<RefundFieldErrors>({});
  const [formError, setFormError] = useState<AppError | null>(null);
  const [done, setDone] = useState<RefundRequested | null>(null);
  const [recalculating, startRecalc] = useTransition();

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setKey(newIdempotencyKey());
      setProposal(initialProposal);
      setKind(enrolmentActive ? "end" : "partial");
      setDraft(draftFrom(initialProposal));
      setFields({});
      setFormError(null);
      setDone(null);
    }
    setOpen(next);
  }

  function update(patch: Partial<RefundDraft>) {
    setDraft((d) => ({ ...d, ...patch }));
    setFields((f) => {
      const next = { ...f };
      for (const k of Object.keys(patch) as RefundField[]) delete next[k];
      return next;
    });
    setFormError(null);
  }

  function applyProposal(p: RefundSuggestion) {
    update({
      sessions: p.sessionsLeft != null ? String(p.sessionsLeft) : draft.sessions,
      released: toDisplayAmount(p.releasedVnd),
      amount: toDisplayAmount(p.amountVnd),
    });
  }

  function recalculate() {
    const effectiveOn = parseDisplayDate(draft.effectiveOn);
    if (effectiveOn === null) {
      setFields((f) => ({ ...f, effectiveOn: { code: "refunds.invalid_date" } }));
      return;
    }
    if (effectiveOn > today) {
      setFields((f) => ({ ...f, effectiveOn: { code: "refunds.effective_in_future" } }));
      return;
    }
    startRecalc(async () => {
      let result: Result<{ proposal: RefundSuggestion | null }>;
      try {
        result = await refundProposalAction({ enrolmentId, effectiveOn });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setProposal(result.data.proposal);
      if (result.data.proposal) applyProposal(result.data.proposal);
    });
  }

  function save() {
    if (inFlight.current) return;
    const parsed = parseRefundDraft({ ...draft, endsEnrolment: kind === "end" }, { today, requireMethod: recordsAtOnce, hasSessions });
    if (!parsed.ok) {
      setFields(parsed.fields);
      return;
    }
    inFlight.current = true;
    setFields({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<RefundRequested>;
      try {
        result = await requestRefundAction({
          enrolmentId,
          amountVnd: parsed.amountVnd,
          priceReleasedVnd: parsed.priceReleasedVnd,
          sessionsReturned: parsed.sessionsReturned,
          endsEnrolment: parsed.endsEnrolment,
          effectiveOn: parsed.effectiveOn,
          reason: parsed.reason,
          method: parsed.method,
          paidOn: parsed.paidOn,
          idempotencyKey: key,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setDone(result.data);
        router.refresh();
        return;
      }
      const error = result.error;
      if (error.fields && Object.keys(error.fields).length > 0) {
        const next: RefundFieldErrors = {};
        for (const [k, code] of Object.entries(error.fields)) {
          if (["effectiveOn", "sessions", "released", "amount", "method", "paidOn", "reason"].includes(k)) next[k as RefundField] = { code };
        }
        if (Object.keys(next).length > 0) {
          setFields(next);
          return;
        }
      }
      setFormError(error);
    });
  }

  const fieldId = (f: RefundField) => `${ids}-${f}`;
  const invalid = (f: RefundField) => (fields[f] ? { "aria-invalid": true as const, "aria-describedby": `${fieldId(f)}-error` } : {});
  const fieldError = (f: RefundField) =>
    fields[f] ? (
      <p className="text-sm text-destructive" id={`${fieldId(f)}-error`}>
        {te(fields[f]!.code as never, (fields[f]!.meta ?? {}) as never)}
      </p>
    ) : null;
  const amountVnd = draft.amount.trim() === "" ? null : parseVnd(draft.amount);
  const releasedVnd = draft.released.trim() === "" ? null : parseVnd(draft.released);
  const changed = proposal !== null && amountVnd !== null && releasedVnd !== null && differsFromProposal({ amountVnd, priceReleasedVnd: releasedVnd }, proposal);
  const title = recordsAtOnce ? t("record") : t("request");

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" className="h-touch md:h-10" onClick={() => openChange(true)} data-testid="request-refund">
        {title}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="request-refund-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{done ? t("title") : recordsAtOnce ? tf("recordTitle") : tf("title")}</DialogTitle>
          <DialogDescription>{courseName}</DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col gap-3" role="status" data-testid="request-refund-done">
            <p className="flex items-start gap-2 font-medium">
              <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
              <span>{done.status === "approved" ? tf("doneApproved") : done.status === "rejected" ? tf("doneRejected") : tf("doneRequested")}</span>
            </p>
            {done.status === "approved" ? (
              <p className="text-sm tabular-nums" data-testid="refund-balance-after">
                {tf("balanceAfter", { state: balanceState(done.balanceVnd), amount: formatVnd(done.balanceVnd === null ? null : Math.abs(done.balanceVnd)) })}
              </p>
            ) : null}
            {done.replayed ? <p className="text-sm text-muted-foreground">{tf("replayed")}</p> : null}
            <DialogFooter>
              <Button type="button" className="h-touch md:h-10" onClick={() => openChange(false)}>
                {tf("close")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="rounded-md border bg-muted/40 p-3 text-sm" data-testid="refund-proposal">
              <p className="font-medium">{tf("proposalTitle")}</p>
              {proposal && proposal.basis === "sessions" ? (
                <p className="tabular-nums">
                  {tf("proposalSessions", { left: proposal.sessionsLeft ?? 0, total: proposal.sessionsPurchased ?? 0, released: formatVnd(proposal.releasedVnd), amount: formatVnd(proposal.amountVnd) })}
                </p>
              ) : proposal && proposal.basis === "months" ? (
                <p className="tabular-nums">
                  {tf("proposalMonths", { left: proposal.daysLeft ?? 0, total: proposal.daysTotal ?? 0, released: formatVnd(proposal.releasedVnd), amount: formatVnd(proposal.amountVnd) })}
                </p>
              ) : (
                <p>{initialProposal === null && proposal === null ? tf("proposalHidden") : tf("proposalNone")}</p>
              )}
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                {proposal && proposal.basis !== "manual" ? (
                  <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" onClick={() => applyProposal(proposal)} data-testid="refund-use-proposal">
                    {tf("useProposal")}
                  </Button>
                ) : null}
                {initialProposal !== null ? (
                  <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" disabled={recalculating} onClick={recalculate} data-testid="refund-recalculate">
                    {recalculating ? tf("recalculating") : tf("recalculate")}
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("effectiveOn")}>{tf("kind")}</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as Kind)} disabled={!enrolmentActive}>
                <SelectTrigger data-testid="refund-kind" aria-label={tf("kind")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="end">{tf("kindEnd")}</SelectItem>
                  <SelectItem value="partial">{tf("kindPartial")}</SelectItem>
                </SelectContent>
              </Select>
              {!enrolmentActive ? <p className="text-xs text-muted-foreground">{tf("kindNotActive")}</p> : null}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("effectiveOn")}>{tf("effectiveOn")}</Label>
              <Input
                id={fieldId("effectiveOn")}
                inputMode="numeric"
                autoComplete="off"
                placeholder={tf("datePlaceholder")}
                value={draft.effectiveOn}
                onChange={(e) => update({ effectiveOn: e.target.value })}
                {...invalid("effectiveOn")}
              />
              <p className="text-xs text-muted-foreground">{tf("effectiveOnHint")}</p>
              {fieldError("effectiveOn")}
            </div>

            {hasSessions ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={fieldId("sessions")}>{tf("sessions")}</Label>
                <Input id={fieldId("sessions")} inputMode="numeric" autoComplete="off" value={draft.sessions} onChange={(e) => update({ sessions: e.target.value })} {...invalid("sessions")} />
                {fieldError("sessions")}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("released")}>{tf("released")}</Label>
              <Input id={fieldId("released")} inputMode="numeric" autoComplete="off" value={draft.released} onChange={(e) => update({ released: e.target.value })} {...invalid("released")} />
              <p className="text-xs text-muted-foreground">{tf("releasedHint")}</p>
              {fieldError("released")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("amount")}>{tf("amount")}</Label>
              <Input
                id={fieldId("amount")}
                inputMode="numeric"
                autoComplete="off"
                placeholder={tf("amountHint")}
                value={draft.amount}
                onChange={(e) => update({ amount: e.target.value })}
                {...invalid("amount")}
              />
              {amountVnd !== null && amountVnd > 0 && !fields.amount ? (
                <p className="text-xs text-muted-foreground tabular-nums" data-testid="refund-amount-preview">
                  {formatVnd(amountVnd)}
                </p>
              ) : null}
              {fieldError("amount")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("method")}>{recordsAtOnce ? tf("method") : tf("methodOptional")}</Label>
              <Select value={draft.method} onValueChange={(v) => update({ method: v as RefundMethodOption })}>
                <SelectTrigger id={fieldId("method")} {...invalid("method")}>
                  <SelectValue placeholder={tf("methodPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {REFUND_METHOD_OPTIONS.map((m) => (
                    <SelectItem key={m} value={m}>
                      {t(`methods.${m}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("method")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("paidOn")}>{recordsAtOnce ? tf("paidOn") : tf("paidOnOptional")}</Label>
              <Input
                id={fieldId("paidOn")}
                inputMode="numeric"
                autoComplete="off"
                placeholder={tf("datePlaceholder")}
                value={draft.paidOn}
                onChange={(e) => update({ paidOn: e.target.value })}
                {...invalid("paidOn")}
              />
              {fieldError("paidOn")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("reason")}>{tf("reason")}</Label>
              <Textarea id={fieldId("reason")} rows={3} maxLength={REFUND_TEXT_MAX} value={draft.reason} onChange={(e) => update({ reason: e.target.value })} data-testid="refund-reason" {...invalid("reason")} />
              {changed ? (
                <p className="text-xs text-warning" data-testid="refund-amount-changed">
                  {tf("amountChanged")}
                </p>
              ) : null}
              {fields.reason ? fieldError("reason") : <p className="text-xs text-muted-foreground">{tf("reasonHint")}</p>}
            </div>

            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="request-refund-error">
                {te(formError.code as never, messageValues(formError.meta) as never)}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {tf("cancel")}
              </Button>
              <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="request-refund-save">
                {pending ? tf("saving") : recordsAtOnce ? tf("submitRecord") : tf("submitRequest")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
