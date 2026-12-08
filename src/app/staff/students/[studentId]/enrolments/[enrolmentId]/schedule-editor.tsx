"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  draftTotals,
  paidInstalmentsLocked,
  parseScheduleDraft,
  toDisplayAmount,
  type DraftFieldErrors,
  type FormError,
  type InstalmentDraft,
} from "@/features/payment-schedules/form";
import type { PaymentScheduleSaved } from "@/features/payment-schedules/service";
import type { Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { savePaymentScheduleAction } from "../../../actions";

// Payment schedule editor (issue #83). Rows of due date (`dd/MM/yyyy`, typed, so the browser's
// locale never shows MM/dd: issue #206) and amount (digits, with or without thousand
// separators). The live summary shows the total and the difference from the agreed price (AC2);
// an instalment with payments cannot be removed and shows what was paid (AC3) while the payments
// do not cover the agreed price (#84: once everything is paid any split is accepted); at most
// `maxInstalments` rows (tenant setting payments.max_instalments). The server checks it all again.

/** Meta figures ending in `Vnd` are formatted as money for the message (`agreedVnd` → `{agreed}`). */
function messageValues(meta: Record<string, string | number> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (k.endsWith("Vnd") && typeof v === "number") out[k.slice(0, -3)] = formatVnd(v);
    else out[k] = v;
  }
  return out;
}

let nextKey = 0;

export function ScheduleEditor({
  enrolmentId,
  stamp,
  agreedPriceVnd,
  paidVnd,
  maxInstalments,
  initial,
}: {
  enrolmentId: string;
  stamp: string;
  agreedPriceVnd: number;
  /** What the enrolment's payments add up to (not voided). */
  paidVnd: number;
  maxInstalments: number;
  initial: InstalmentDraft[];
}) {
  const t = useTranslations("paymentSchedule.form");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [drafts, setDrafts] = useState<InstalmentDraft[]>(initial);
  const [rowErrors, setRowErrors] = useState<Record<number, DraftFieldErrors>>({});
  const [formError, setFormError] = useState<FormError | null>(null);
  const { totalVnd, differenceVnd } = draftTotals(drafts, agreedPriceVnd);
  const atMax = drafts.length >= maxInstalments;
  const paidLocks = paidInstalmentsLocked(paidVnd, agreedPriceVnd);
  const message = (e: FormError) => te(e.code as never, messageValues(e.meta) as never);

  function update(index: number, patch: Partial<InstalmentDraft>) {
    setDrafts((d) => d.map((x, i) => (i === index ? { ...x, ...patch } : x)));
    setRowErrors((r) => {
      if (!r[index]) return r;
      const next = { ...r };
      delete next[index];
      return next;
    });
    setFormError(null);
  }

  function add() {
    if (atMax) return;
    // A new instalment starts with what is left to schedule, if anything.
    setDrafts((d) => [...d, { key: `added-${++nextKey}`, id: null, dueDate: "", amount: differenceVnd > 0 ? toDisplayAmount(differenceVnd) : "", paidVnd: 0 }]);
    setRowErrors({});
    setFormError(null);
  }

  function remove(index: number) {
    if (paidLocks && drafts[index].paidVnd > 0) return;
    setDrafts((d) => d.filter((_, i) => i !== index));
    setRowErrors({});
    setFormError(null);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseScheduleDraft(drafts, { agreedPriceVnd, maxInstalments, paidVnd, stored: initial.flatMap((d) => (d.id ? [{ id: d.id, paidVnd: d.paidVnd }] : [])) });
    if (!parsed.ok) {
      setRowErrors(parsed.rows);
      setFormError(parsed.form);
      return;
    }
    setRowErrors({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<PaymentScheduleSaved>;
      try {
        result = await savePaymentScheduleAction({ enrolmentId, stamp, instalments: parsed.instalments });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setFormError({ code: result.error.code, meta: result.error.meta });
        return;
      }
      toast.success(result.data.changed ? t("saved") : t("unchanged"));
      router.refresh();
    });
  }

  const reloadable = formError?.code === "conflict.stale" || formError?.code === "payment_schedule.paid_removed";

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="schedule-editor">
      <h3 className="text-sm font-semibold">{t("heading")}</h3>
      <ol className="flex flex-col gap-3">
        {drafts.map((d, i) => {
          const e = rowErrors[i] ?? {};
          const dateId = `${ids}-${d.key}-dueDate`;
          const amountId = `${ids}-${d.key}-amount`;
          const locked = paidLocks && d.paidVnd > 0;
          return (
            <li key={d.key} className="grid gap-3 rounded-md border p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-start" data-testid="schedule-draft-row">
              <p className="text-sm font-medium sm:col-span-3">{t("instalment", { n: i + 1 })}</p>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={dateId}>{t("dueDate")}</Label>
                <Input
                  id={dateId}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={t("datePlaceholder")}
                  value={d.dueDate}
                  onChange={(ev) => update(i, { dueDate: ev.target.value })}
                  {...(e.dueDate ? { "aria-invalid": true, "aria-describedby": `${dateId}-error` } : {})}
                />
                {e.dueDate && (
                  <p className="text-sm text-destructive" id={`${dateId}-error`}>
                    {te(e.dueDate as never)}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={amountId}>{t("amount")}</Label>
                <Input
                  id={amountId}
                  inputMode="numeric"
                  autoComplete="off"
                  value={d.amount}
                  onChange={(ev) => update(i, { amount: ev.target.value })}
                  {...(e.amount ? { "aria-invalid": true, "aria-describedby": `${amountId}-error` } : {})}
                />
                {d.paidVnd > 0 && (
                  <p className="text-xs text-muted-foreground">{t(locked ? "paidNote" : "paidNoteUnlocked", { amount: formatVnd(d.paidVnd) })}</p>
                )}
                {e.amount && (
                  <p className="text-sm text-destructive" id={`${amountId}-error`}>
                    {te(e.amount as never)}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5 sm:pt-6">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-touch"
                  className="md:size-10"
                  onClick={() => remove(i)}
                  disabled={locked || drafts.length === 1}
                  aria-label={t("remove", { n: i + 1 })}
                  title={locked ? t("removeLocked") : t("remove", { n: i + 1 })}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={add} disabled={atMax}>
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
        <span className="text-xs text-muted-foreground">{t("maxHint", { max: maxInstalments })}</span>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-muted/50 p-3 text-sm" data-testid="schedule-summary" aria-live="polite">
        <dt className="text-muted-foreground">{t("agreed")}</dt>
        <dd className="text-right tabular-nums">{formatVnd(agreedPriceVnd)}</dd>
        <dt className="text-muted-foreground">{t("total")}</dt>
        <dd className="text-right tabular-nums" data-testid="schedule-total">
          {formatVnd(totalVnd)}
        </dd>
        <dt className="text-muted-foreground">{t("difference")}</dt>
        <dd className={`text-right tabular-nums ${differenceVnd === 0 ? "" : "text-destructive"}`} data-testid="schedule-difference">
          {t("differenceValue", { direction: differenceVnd > 0 ? "short" : differenceVnd < 0 ? "over" : "none", amount: formatVnd(Math.abs(differenceVnd)) })}
        </dd>
      </dl>

      {formError && (
        <div className="flex flex-col items-start gap-2" role="alert" data-testid="schedule-error">
          <p className="text-sm text-destructive">{message(formError)}</p>
          {reloadable && (
            <Button type="button" variant="outline" size="sm" onClick={() => router.refresh()}>
              {t("reload")}
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending} className="h-touch md:h-10">
          {t("save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-touch md:h-10"
          disabled={pending}
          onClick={() => {
            setDrafts(initial);
            setRowErrors({});
            setFormError(null);
          }}
        >
          {t("reset")}
        </Button>
      </div>
    </form>
  );
}
