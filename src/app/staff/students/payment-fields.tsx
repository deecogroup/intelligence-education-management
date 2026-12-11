"use client";

import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PAYMENT_METHOD_OPTIONS, PAYMENT_NOTE_MAX, type PaymentDraft, type PaymentField, type PaymentFieldErrors, type PaymentMethodOption } from "@/features/payments/form";
import { formatDate } from "@/lib/format/date";
import { formatVnd, parseVnd } from "@/lib/format/money";

// The four fields of a payment (amount, method, paid date, note) shared by the record dialog
// (issue #84) and the correct dialog (issue #86): same formats, same errors, same backdate note rule.

/** Meta figures ending in `Vnd` are formatted as money for the message (`balanceVnd` → `{balance}`); ISO dates in keys ending in `Day` as dd/mm/yyyy (`firstDay`). */
export function messageValues(meta: Record<string, string | number> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (k.endsWith("Vnd") && typeof v === "number") out[k.slice(0, -3)] = formatVnd(k === "balanceVnd" ? Math.max(0, v) : v);
    else if (/Day$/.test(k) && typeof v === "string") out[k] = formatDate(v);
    else out[k] = v;
  }
  return out;
}

export function PaymentFields({
  ids,
  draft,
  fields,
  onChange,
  noteRequired,
  backdateNoteDays,
}: {
  /** Prefix for the field ids (useId of the dialog). */
  ids: string;
  draft: PaymentDraft;
  fields: PaymentFieldErrors;
  onChange: (patch: Partial<PaymentDraft>) => void;
  noteRequired: boolean;
  backdateNoteDays: number;
}) {
  const t = useTranslations("payments");
  const te = useTranslations("errors");
  const fieldId = (f: PaymentField) => `${ids}-${f}`;
  const invalid = (f: PaymentField) => (fields[f] ? { "aria-invalid": true as const, "aria-describedby": `${fieldId(f)}-error` } : {});
  const fieldError = (f: PaymentField) =>
    fields[f] ? (
      <p className="text-sm text-destructive" id={`${fieldId(f)}-error`}>
        {te(fields[f]!.code as never, (fields[f]!.meta ?? {}) as never)}
      </p>
    ) : null;
  const amountPreview = draft.amount.trim() === "" ? null : parseVnd(draft.amount);

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId("amount")}>{t("fields.amount")}</Label>
        <Input
          id={fieldId("amount")}
          inputMode="numeric"
          autoComplete="off"
          placeholder={t("fields.amountHint")}
          value={draft.amount}
          onChange={(e) => onChange({ amount: e.target.value })}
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
        <Select value={draft.method} onValueChange={(v) => onChange({ method: v as PaymentMethodOption })}>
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
          onChange={(e) => onChange({ paidOn: e.target.value })}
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
          onChange={(e) => onChange({ note: e.target.value })}
          {...invalid("note")}
        />
        {noteRequired && !fields.note ? <p className="text-xs text-muted-foreground">{t("fields.noteRequiredHint", { days: backdateNoteDays })}</p> : null}
        {fieldError("note")}
      </div>
    </>
  );
}
