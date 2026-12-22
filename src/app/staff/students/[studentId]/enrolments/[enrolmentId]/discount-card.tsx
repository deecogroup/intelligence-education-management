"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { DiscountStatusBadge, dayInZone } from "@/components/manual-discounts/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { DISCOUNT_TEXT_MAX, type DiscountRequestItem } from "@/features/manual-discounts/types";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd, parseVnd } from "@/lib/format/money";
import { proposeDiscountAction, withdrawDiscountAction } from "../../../discount-actions";

// Manual discounts of an enrolment (issue #147 AC1, AC3, AC5): propose an amount and a reason, see the request
// that waits ("Giá chờ duyệt") and the history. The price only changes once the owner approves; a branch manager
// never edits the price directly. The server checks the role, the center's setting and the amount again.
export function DiscountCard({
  enrolmentId,
  courseName,
  agreedPriceVnd,
  requests,
  canPropose,
  canOpenApprovals,
  timeZone,
}: {
  enrolmentId: string;
  courseName: string;
  agreedPriceVnd: number | null;
  requests: DiscountRequestItem[];
  canPropose: boolean;
  canOpenApprovals: boolean;
  timeZone: string;
}) {
  const t = useTranslations("manualDiscounts");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const waiting = requests.find((r) => r.status === "pending") ?? null;
  const history = requests.filter((r) => r.status !== "pending");
  const fieldError = (k: string) => error?.fields?.[k];
  const errorText = (code: string, meta?: Record<string, string | number>) => te(code as never, { ...(meta ?? {}), agreedPriceVnd: meta?.agreedPriceVnd !== undefined ? formatVnd(Number(meta.agreedPriceVnd)) : "" } as never);

  if (!canPropose && requests.length === 0) return null;

  function openChange(next: boolean) {
    if (!next && pending) return;
    if (next) {
      setAmount("");
      setReason("");
      setError(null);
    }
    setOpen(next);
  }

  function submit() {
    const parsed = parseVnd(amount);
    if (parsed === null || parsed < 1) {
      setError({ code: "validation.invalid", fields: { amountVnd: "validation.invalid" } });
      return;
    }
    if (reason.trim() === "") {
      setError({ code: "validation.invalid", fields: { reason: "validation.required" } });
      return;
    }
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await proposeDiscountAction({ enrolmentId, amountVnd: parsed, reason });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "discount_request.already_pending") router.refresh();
        return;
      }
      toast.success(t("form.done"));
      setOpen(false);
      router.refresh();
    });
  }

  function withdraw(r: DiscountRequestItem) {
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await withdrawDiscountAction({ id: r.id, version: r.version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        toast.error(errorText(result.error.code, result.error.meta));
        router.refresh();
        return;
      }
      toast.success(t("card.withdrawn"));
      router.refresh();
    });
  }

  return (
    <Card data-testid="discount-card">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("card.title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("card.intro")}</p>

        {waiting ? (
          <div className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="status" data-testid="discount-pending">
            <span className="flex flex-wrap items-center gap-2">
              <DiscountStatusBadge status="pending" />
              <span className="font-medium tabular-nums" data-testid="discount-pending-amount">
                {formatVnd(waiting.requestedAmountVnd)}
              </span>
            </span>
            <p className="break-words" data-testid="discount-pending-reason">
              {t("card.reasonLine", { reason: waiting.reason })}
            </p>
            <p className="text-xs text-muted-foreground">{t("card.proposedBy", { name: waiting.proposedBy.name, date: dayInZone(waiting.proposedAt, timeZone) })}</p>
            <div className="flex flex-wrap gap-2">
              {waiting.canWithdraw ? (
                <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => withdraw(waiting)} data-testid="discount-withdraw">
                  {t("card.withdraw")}
                </Button>
              ) : null}
              {canOpenApprovals ? (
                <Button asChild variant="outline" className="h-touch md:h-10">
                  <Link href="/staff/approvals" data-testid="discount-open-approvals">
                    {t("card.openApprovals")}
                  </Link>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {canPropose ? (
          <div>
            <Button type="button" className="h-touch md:h-10" onClick={() => openChange(true)} data-testid="discount-request-open">
              {t("card.request")}
            </Button>
          </div>
        ) : null}

        {history.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{t("card.history")}</h3>
            <ul className="flex flex-col gap-2" data-testid="discount-history">
              {history.map((r) => (
                <li key={r.id} className="flex min-w-0 flex-col gap-1 rounded-md border p-3 text-sm" data-testid="discount-history-item">
                  <span className="flex flex-wrap items-center gap-2">
                    <DiscountStatusBadge status={r.status} testId="discount-history-status" />
                    <span className="tabular-nums">
                      {r.status === "approved" && r.decidedAmountVnd !== null && r.decidedAmountVnd !== r.requestedAmountVnd
                        ? t("card.grantedOf", { granted: formatVnd(r.decidedAmountVnd), requested: formatVnd(r.requestedAmountVnd) })
                        : formatVnd(r.status === "approved" && r.decidedAmountVnd !== null ? r.decidedAmountVnd : r.requestedAmountVnd)}
                    </span>
                  </span>
                  <span className="break-words text-muted-foreground">{t("card.reasonLine", { reason: r.reason })}</span>
                  {r.decisionNote ? <span className="break-words text-muted-foreground">{t("card.noteLine", { note: r.decisionNote })}</span> : null}
                  <span className="text-xs text-muted-foreground">
                    {t("card.proposedBy", { name: r.proposedBy.name, date: dayInZone(r.proposedAt, timeZone) })}
                    {r.status === "closed" && r.decidedAt ? ` · ${t("card.closedOn", { date: dayInZone(r.decidedAt, timeZone) })}` : null}
                    {r.status !== "closed" && r.decidedAt && r.decidedBy ? ` · ${t(r.status === "withdrawn" ? "card.withdrawnBy" : "card.decidedBy", { name: r.decidedBy.name, date: dayInZone(r.decidedAt, timeZone) })}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>

      <Dialog open={open} onOpenChange={openChange}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-testid="discount-request-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t("form.title")}</DialogTitle>
            <DialogDescription>{t("form.description", { course: courseName, price: formatVnd(agreedPriceVnd) })}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-amount`}>{t("form.amount")}</Label>
              <Input
                id={`${ids}-amount`}
                inputMode="numeric"
                autoComplete="off"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={fieldError("amountVnd") ? true : undefined}
                data-testid="discount-amount"
              />
              {fieldError("amountVnd") ? (
                <p className="text-sm text-destructive" data-testid="discount-amount-error">
                  {errorText(fieldError("amountVnd")!, error?.meta)}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">{t("form.amountHint")}</p>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-reason`}>{t("form.reason")}</Label>
              <Textarea
                id={`${ids}-reason`}
                rows={3}
                maxLength={DISCOUNT_TEXT_MAX}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                aria-invalid={fieldError("reason") ? true : undefined}
                data-testid="discount-reason"
              />
              {fieldError("reason") ? <p className="text-sm text-destructive">{errorText(fieldError("reason")!)}</p> : <p className="text-xs text-muted-foreground">{t("form.reasonHint")}</p>}
            </div>
            {error && !error.fields ? (
              <p className="text-sm text-destructive" role="alert" data-testid="discount-form-error">
                {errorText(error.code, error.meta)}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {t("form.cancel")}
              </Button>
              <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="discount-submit">
                {pending ? t("form.saving") : t("form.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
