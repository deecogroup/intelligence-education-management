"use client";

import { AlertCircleIcon, CheckIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { itemTitle, monthLabel, branchText } from "@/features/owner-approvals/labels";
import { APPROVAL_NOTE_MAX, type OwnerApprovalDecided, type OwnerApprovalDetail, type OwnerApprovalItem } from "@/features/owner-approvals/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd, parseVnd } from "@/lib/format/money";
import { decideApprovalAction } from "../../actions";

type Props = {
  item: OwnerApprovalItem;
  discount: OwnerApprovalDetail["discount"];
  payParts: OwnerApprovalDetail["payParts"];
  today: string;
  timeZone: string;
  children: ReactNode;
};

type Sheet = "change" | "decline" | "refund" | null;

// The decision screen of one waiting item (issue #163): the body (server-rendered) and the action bar. On a phone the
// bar sits at the bottom of the screen with 44 px buttons; on a desktop it follows the content. "Sửa số tiền" and
// "Từ chối" open a dialog (amount, note); the refund's approval asks for method and date. The server decides: it checks
// the owner, the version and the module's own rules again, and a refusal comes back as a message here. After a decision
// the screen is replaced by its result with a link to the next waiting item.
export function DecisionScreen({ item, discount, payParts, today, children }: Props) {
  const t = useTranslations("ownerApprovals");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [done, setDone] = useState<OwnerApprovalDecided | null>(null);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [method, setMethod] = useState<"bank_transfer" | "cash" | "card">("bank_transfer");
  const [paidOn, setPaidOn] = useState(today);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values as never);
  const errorText = (e: AppError) => te(e.code as never, { agreedPriceVnd: "", ...(e.meta ?? {}) } as never);

  function open(next: Exclude<Sheet, null>) {
    setError(null);
    setFieldError(null);
    setNote("");
    setAmount(discount ? String(discount.requestedAmountVnd) : "");
    setSheet(next);
  }
  function close() {
    if (pending) return;
    setSheet(null);
    setFieldError(null);
  }

  function send(input: Record<string, unknown>) {
    setError(null);
    startTransition(async () => {
      let result: Result<OwnerApprovalDecided>;
      try {
        result = await decideApprovalAction({ type: item.type, id: item.id, ...input });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "conflict.stale" || result.error.code === "not_found") router.refresh();
        return;
      }
      setSheet(null);
      setDone(result.data);
    });
  }

  const version = item.type === "pay_statement" ? { parts: payParts ?? [] } : { version: item.version };
  const approve = () => {
    switch (item.type) {
      case "discount":
        return send({ ...version, decision: "approved" });
      case "refund":
        return open("refund");
      default:
        return send(version);
    }
  };

  function submitChange() {
    const n = parseVnd(amount);
    if (!discount || n === null || n < 1 || n > discount.requestedAmountVnd) {
      setFieldError(t("sheetChange.error", { amount: formatVnd(discount?.requestedAmountVnd ?? 0) }));
      return;
    }
    send({ ...version, decision: "approved", amountVnd: n });
  }
  function submitDecline() {
    if (note.trim() === "") {
      setFieldError(t("sheetDecline.error"));
      return;
    }
    send(item.type === "refund" ? { approve: false, note } : { ...version, decision: "declined", note });
  }
  function submitRefund() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      setFieldError(t("sheetRefund.dateError"));
      return;
    }
    send({ approve: true, method, paidOn });
  }

  if (done) return <DoneView item={item} done={done} tr={tr} />;

  const label = {
    discount: discount ? t("a.approveAmount", { amount: formatVnd(discount.requestedAmountVnd) }) : t("a.approve"),
    refund: t("a.approveRefund"),
    commission_statement: t("a.approveCommission"),
    pay_statement: t("a.approvePay"),
    promotion_draft: t("a.activate"),
  }[item.type];
  const a = item.actions;
  const dialogError = (field: string | null) =>
    field ? (
      <p className="flex items-start gap-1 text-sm text-destructive" role="alert" data-testid="approval-field-error">
        <AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{field}</span>
      </p>
    ) : null;
  const serverError = (e: AppError | null) =>
    e ? (
      <p className="flex items-start gap-1 text-sm text-destructive" role="alert" data-testid="approval-error">
        <AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{errorText(e)}</span>
      </p>
    ) : null;

  return (
    <>
      {children}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background p-3 lg:static lg:mx-auto lg:w-full lg:max-w-3xl lg:border-0 lg:p-0" data-testid="approval-bar">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
          {!sheet ? serverError(error) : null}
          {item.type === "refund" && a.decline && !a.approve ? <p className="text-sm text-muted-foreground">{t("a.selfApproval")}</p> : null}
          {!a.approve && !a.decline ? <p className="text-sm text-muted-foreground">{t("a.cannotApprove")}</p> : null}
          {a.approve ? (
            <Button type="button" size="lg" disabled={pending} onClick={approve} data-testid="approval-approve">
              {pending && !sheet ? t("a.working") : label}
            </Button>
          ) : null}
          {a.change || a.decline ? (
            <div className="grid grid-cols-2 gap-2">
              {a.change ? (
                <Button type="button" size="lg" variant="outline" disabled={pending} onClick={() => open("change")} data-testid="approval-change">
                  {t("a.change")}
                </Button>
              ) : null}
              {a.decline ? (
                <Button type="button" size="lg" variant="outline" disabled={pending} onClick={() => open("decline")} className={a.change ? "text-destructive" : "col-span-2 text-destructive"} data-testid="approval-decline">
                  {t("a.decline")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {!a.change && !a.decline ? <p className="text-center text-xs text-muted-foreground">{item.type === "promotion_draft" ? t("a.promoNote") : t("a.desktopOnly")}</p> : null}
        </div>
      </div>

      <Dialog open={sheet === "change"} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent data-testid="approval-sheet-change">
          <DialogHeader>
            <DialogTitle>{t("sheetChange.title")}</DialogTitle>
            <DialogDescription>{t("sheetChange.hint", { amount: formatVnd(discount?.requestedAmountVnd ?? 0) })}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitChange();
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-amount`}>{t("sheetChange.label")}</Label>
              <Input id={`${ids}-amount`} inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={fieldError ? true : undefined} data-testid="approval-amount-input" />
              {dialogError(fieldError)}
              {serverError(error)}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t("a.cancel")}
              </Button>
              <Button type="submit" disabled={pending} data-testid="approval-change-submit">
                {t("sheetChange.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={sheet === "decline"} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent data-testid="approval-sheet-decline">
          <DialogHeader>
            <DialogTitle>{t("sheetDecline.title")}</DialogTitle>
            <DialogDescription>{itemTitle(tr, item)}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitDecline();
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-note`}>{t("sheetDecline.label")}</Label>
              <Textarea id={`${ids}-note`} rows={4} maxLength={APPROVAL_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={fieldError ? true : undefined} data-testid="approval-note" />
              <p className="text-xs text-muted-foreground">{item.type === "refund" ? t("sheetDecline.hintRefund") : t("sheetDecline.hint")}</p>
              {dialogError(fieldError)}
              {serverError(error)}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t("a.cancel")}
              </Button>
              <Button type="submit" variant="destructive" disabled={pending} data-testid="approval-decline-submit">
                {t("sheetDecline.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={sheet === "refund"} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent data-testid="approval-sheet-refund">
          <DialogHeader>
            <DialogTitle>{t("sheetRefund.title")}</DialogTitle>
            <DialogDescription>{t("sheetRefund.intro")}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitRefund();
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-method`}>{t("sheetRefund.method")}</Label>
              <Select value={method} onValueChange={(v) => setMethod(v as "bank_transfer" | "cash" | "card")}>
                <SelectTrigger id={`${ids}-method`} data-testid="approval-method">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bank_transfer">{t("sheetRefund.methods.bank_transfer")}</SelectItem>
                  <SelectItem value="cash">{t("sheetRefund.methods.cash")}</SelectItem>
                  <SelectItem value="card">{t("sheetRefund.methods.card")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-paidOn`}>{t("sheetRefund.date")}</Label>
              <DateInput id={`${ids}-paidOn`} value={paidOn} max={today} onValueChange={setPaidOn} data-testid="approval-paid-on" />
              {dialogError(fieldError)}
              {serverError(error)}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t("a.cancel")}
              </Button>
              <Button type="submit" disabled={pending} data-testid="approval-refund-submit">
                {t("sheetRefund.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DoneView({ item, done, tr }: { item: OwnerApprovalItem; done: OwnerApprovalDecided; tr: (key: string, values?: Record<string, string | number>) => string }) {
  const declined = done.outcome === "declined";
  const subject = item.subject ?? "";
  const text = (() => {
    switch (done.outcome) {
      case "declined":
        return tr("done.declinedText");
      case "changed":
        return tr("done.changedText", { amount: formatVnd(done.amountVnd), old: formatVnd(done.requestedAmountVnd), subject });
      case "activated":
        return tr("done.activatedText", { subject });
      case "approved":
        switch (item.type) {
          case "discount":
            return tr("done.approvedDiscount", { amount: formatVnd(done.amountVnd), subject });
          case "refund":
            return tr("done.approvedRefund", {
              amount: formatVnd(done.amountVnd),
              subject,
              method: done.method ? tr(`sheetRefund.methods.${done.method}`).toLowerCase() : "",
              date: done.paidOn ? formatDate(done.paidOn) : "",
            });
          case "commission_statement":
            return tr("done.approvedCommission", { month: monthLabel(item.context), branch: branchText(tr, item) });
          default:
            return tr("done.approvedPay", { month: monthLabel(item.context), branch: branchText(tr, item) });
        }
    }
  })();
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-6 py-8 text-center" data-testid="approval-done" data-outcome={done.outcome}>
      <span className={`flex size-16 items-center justify-center rounded-full ${declined ? "bg-muted text-muted-foreground" : "bg-success text-success-foreground"}`} aria-hidden>
        {declined ? <XIcon className="size-8" /> : <CheckIcon className="size-8" />}
      </span>
      <div className="flex flex-col gap-2" role="status">
        <h1 className="text-xl font-semibold">{tr(`done.${done.outcome}`)}</h1>
        <p className="text-muted-foreground">{text}</p>
        <p className="text-sm text-muted-foreground" data-testid="approval-remaining">
          {done.remaining > 0 ? tr("done.remaining", { n: done.remaining }) : tr("done.remainingNone")}
        </p>
      </div>
      <div className="flex w-full max-w-xs flex-col gap-2">
        {done.nextHref ? (
          <Button asChild size="lg">
            <Link href={done.nextHref} data-testid="approval-next">
              {tr("done.next")}
            </Link>
          </Button>
        ) : null}
        <Button asChild size="lg" variant={done.nextHref ? "outline" : "default"}>
          <Link href="/staff/approvals/m" data-testid="approval-to-list">
            {tr("done.toList")}
          </Link>
        </Button>
      </div>
    </div>
  );
}
