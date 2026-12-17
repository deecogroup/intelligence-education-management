"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { DiscountStatusBadge, dayInZone } from "@/components/manual-discounts/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { DISCOUNT_TEXT_MAX, type DiscountRequestItem } from "@/features/manual-discounts/types";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd, parseVnd } from "@/lib/format/money";
import { decideDiscountAction, withdrawDiscountAction } from "../students/discount-actions";

// The approvals list (issue #147 AC2): a table on desktop, cards on phones. "Quyết định" opens the decision
// dialog: the amount (the requested one or less) and a note (required to decline). The server checks the role,
// the center's setting and the amount again; a request someone else decided meanwhile comes back as stale.
export function ApprovalsView({ items, timeZone }: { items: DiscountRequestItem[]; timeZone: string }) {
  const t = useTranslations("manualDiscounts");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [deciding, setDeciding] = useState<DiscountRequestItem | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const errorText = (code: string, meta?: Record<string, string | number>) => te(code as never, { ...(meta ?? {}), agreedPriceVnd: meta?.agreedPriceVnd !== undefined ? formatVnd(Number(meta.agreedPriceVnd)) : "" } as never);
  const fieldError = (k: string) => error?.fields?.[k];

  function open(r: DiscountRequestItem) {
    setDeciding(r);
    setAmount(String(r.requestedAmountVnd));
    setNote("");
    setError(null);
  }
  function close() {
    if (pending) return;
    setDeciding(null);
    setError(null);
  }

  function decide(decision: "approved" | "declined") {
    if (!deciding) return;
    const parsed = parseVnd(amount);
    if (decision === "approved" && (parsed === null || parsed < 1)) {
      setError({ code: "validation.invalid", fields: { amountVnd: "validation.invalid" } });
      return;
    }
    if (decision === "declined" && note.trim() === "") {
      setError({ code: "discount_request.note_required", fields: { note: "discount_request.note_required" } });
      return;
    }
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await decideDiscountAction({
          id: deciding.id,
          version: deciding.version,
          decision,
          ...(decision === "approved" && parsed !== null ? { amountVnd: parsed } : {}),
          ...(note.trim() ? { note } : {}),
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (["conflict.stale", "discount_request.final", "not_found", "discount_request.enrolment_not_active"].includes(result.error.code)) router.refresh();
        return;
      }
      toast.success(t(decision === "approved" ? "decision.approvedDone" : "decision.declinedDone"));
      setDeciding(null);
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

  const amountText = (r: DiscountRequestItem) =>
    r.status === "approved" && r.decidedAmountVnd !== null && r.decidedAmountVnd !== r.requestedAmountVnd
      ? t("card.grantedOf", { granted: formatVnd(r.decidedAmountVnd), requested: formatVnd(r.requestedAmountVnd) })
      : formatVnd(r.status === "approved" && r.decidedAmountVnd !== null ? r.decidedAmountVnd : r.requestedAmountVnd);

  const actions = (r: DiscountRequestItem) => (
    <div className="flex flex-wrap gap-2">
      {r.canDecide ? (
        <Button type="button" size="sm" className="h-touch md:h-9" onClick={() => open(r)} data-testid="approval-decide">
          {t("approvals.decide")}
        </Button>
      ) : null}
      {r.canWithdraw ? (
        <Button type="button" size="sm" variant="outline" className="h-touch md:h-9" disabled={pending} onClick={() => withdraw(r)} data-testid="approval-withdraw">
          {t("card.withdraw")}
        </Button>
      ) : null}
      <Button asChild size="sm" variant="outline" className="h-touch md:h-9">
        <Link href={`/staff/students/${r.studentId}/enrolments/${r.enrolmentId}`} data-testid="approval-open-enrolment">
          {t("approvals.openEnrolment")}
        </Link>
      </Button>
    </div>
  );

  return (
    <>
      <div className="hidden text-sm lg:block" data-testid="approvals-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("approvals.columns.student")}</TableHead>
              <TableHead>{t("approvals.columns.branch")}</TableHead>
              <TableHead className="text-right">{t("approvals.columns.price")}</TableHead>
              <TableHead className="text-right">{t("approvals.columns.amount")}</TableHead>
              <TableHead>{t("approvals.columns.reason")}</TableHead>
              <TableHead>{t("approvals.columns.proposedBy")}</TableHead>
              <TableHead>{t("approvals.columns.status")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("approvals.columns.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((r) => (
              <TableRow key={r.id} data-testid="approval-row" data-status={r.status}>
                <TableCell>
                  <span className="font-medium">{r.studentName}</span>
                  <span className="block text-xs text-muted-foreground">{r.courseName}</span>
                </TableCell>
                <TableCell>{r.branchName}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{r.currentAgreedPriceVnd === null ? "" : formatVnd(r.currentAgreedPriceVnd)}</TableCell>
                <TableCell className="text-right font-medium whitespace-nowrap tabular-nums">{amountText(r)}</TableCell>
                <TableCell className="max-w-xs break-words">
                  {r.reason}
                  {r.decisionNote ? <span className="block text-xs text-muted-foreground">{t("card.noteLine", { note: r.decisionNote })}</span> : null}
                </TableCell>
                <TableCell>
                  {r.proposedBy.name}
                  <span className="block text-xs text-muted-foreground">{dayInZone(r.proposedAt, timeZone)}</span>
                </TableCell>
                <TableCell>
                  <DiscountStatusBadge status={r.status} />
                </TableCell>
                <TableCell>{actions(r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="approvals-cards">
        {items.map((r) => (
          <li key={r.id} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3" data-testid="approval-card" data-status={r.status}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium break-words">{r.studentName}</div>
                <div className="text-xs text-muted-foreground break-words">
                  {r.courseName} · {r.branchName}
                </div>
              </div>
              <DiscountStatusBadge status={r.status} testId="approval-card-status" />
            </div>
            <div className="flex justify-between gap-3 text-sm">
              <span className="text-muted-foreground">{t("approvals.columns.amount")}</span>
              <span className="font-semibold tabular-nums">{amountText(r)}</span>
            </div>
            {r.currentAgreedPriceVnd !== null ? (
              <div className="flex justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{t("approvals.columns.price")}</span>
                <span className="tabular-nums">{formatVnd(r.currentAgreedPriceVnd)}</span>
              </div>
            ) : null}
            <p className="text-sm break-words">{t("card.reasonLine", { reason: r.reason })}</p>
            {r.decisionNote ? <p className="text-sm break-words text-muted-foreground">{t("card.noteLine", { note: r.decisionNote })}</p> : null}
            <p className="text-xs text-muted-foreground">{t("card.proposedBy", { name: r.proposedBy.name, date: dayInZone(r.proposedAt, timeZone) })}</p>
            {actions(r)}
          </li>
        ))}
      </ul>

      <Dialog open={deciding !== null} onOpenChange={(v) => !v && close()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-testid="decision-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
          {deciding ? (
            <>
              <DialogHeader>
                <DialogTitle>{t("decision.title")}</DialogTitle>
                <DialogDescription>{t("decision.description", { student: deciding.studentName, course: deciding.courseName })}</DialogDescription>
              </DialogHeader>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t("approvals.columns.price")}</dt>
                <dd className="tabular-nums" data-testid="decision-price">
                  {deciding.currentAgreedPriceVnd === null ? "" : formatVnd(deciding.currentAgreedPriceVnd)}
                </dd>
                <dt className="text-muted-foreground">{t("decision.requested")}</dt>
                <dd className="tabular-nums">{formatVnd(deciding.requestedAmountVnd)}</dd>
                <dt className="text-muted-foreground">{t("approvals.columns.reason")}</dt>
                <dd className="break-words" data-testid="decision-reason">
                  {deciding.reason}
                </dd>
              </dl>
              <form
                className="flex flex-col gap-4"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  decide("approved");
                }}
              >
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-amount`}>{t("decision.amount")}</Label>
                  <Input id={`${ids}-amount`} inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={fieldError("amountVnd") ? true : undefined} data-testid="decision-amount" />
                  {fieldError("amountVnd") ? (
                    <p className="text-sm text-destructive" data-testid="decision-amount-error">
                      {errorText(fieldError("amountVnd")!, error?.meta)}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("decision.amountHint", { amount: formatVnd(deciding.requestedAmountVnd) })}</p>
                  )}
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-note`}>{t("decision.note")}</Label>
                  <Textarea id={`${ids}-note`} rows={3} maxLength={DISCOUNT_TEXT_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={fieldError("note") ? true : undefined} data-testid="decision-note" />
                  {fieldError("note") ? <p className="text-sm text-destructive" data-testid="decision-note-error">{errorText(fieldError("note")!)}</p> : <p className="text-xs text-muted-foreground">{t("decision.noteHint")}</p>}
                </div>
                {error && !error.fields ? (
                  <p className="text-sm text-destructive" role="alert" data-testid="decision-error">
                    {errorText(error.code, error.meta)}
                  </p>
                ) : null}
                <DialogFooter>
                  <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={close}>
                    {t("decision.cancel")}
                  </Button>
                  <Button type="button" variant="destructive" className="h-touch md:h-10" disabled={pending} onClick={() => decide("declined")} data-testid="decision-decline">
                    {t("decision.decline")}
                  </Button>
                  <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="decision-approve">
                    {t("decision.approve")}
                  </Button>
                </DialogFooter>
              </form>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
