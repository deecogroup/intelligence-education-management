"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { requestSupportAccess, type RequestState } from "../actions";

type Option = { value: string; label: string };

function Options({ legend, name, options, chosen, inline }: { legend: string; name: string; options: Option[]; chosen: string; inline?: boolean }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className={inline ? "flex flex-wrap gap-x-6" : "flex flex-col"}>
        {options.map((o) => (
          <label key={o.value} className="flex min-h-touch items-center gap-2 text-sm">
            <input type="radio" name={name} value={o.value} defaultChecked={o.value === chosen} className="size-4 accent-primary" required />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function RequestForm({ tenantId, reasons, lengths }: { tenantId: string; reasons: Option[]; lengths: Option[] }) {
  const t = useTranslations("supportAdmin.form");
  const [state, action, pending] = useActionState<RequestState, FormData>(requestSupportAccess, undefined);
  const textError = state?.error === "invalid_reason";
  const summary = {
    invalid: t("invalid"),
    invalid_reason: t("summary"),
    already_open: t("alreadyOpen"),
    too_many_requests: t("tooMany"),
    center_not_active: t("notActive"),
  };
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {state && !pending && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {summary[state.error]}
        </p>
      )}
      <input type="hidden" name="tenantId" value={tenantId} />
      <Options legend={t("reason")} name="reasonCode" options={reasons} chosen={state?.reasonCode ?? reasons[0]!.value} />
      <div className="flex flex-col gap-2">
        <Label htmlFor="reason">{t("text")}</Label>
        <Textarea
          id="reason"
          name="reason"
          rows={4}
          maxLength={500}
          defaultValue={state?.reason}
          aria-invalid={textError || undefined}
          aria-describedby={textError ? "reason-hint reason-error" : "reason-hint"}
          required
        />
        <p id="reason-hint" className="text-sm text-muted-foreground">
          {t("textHint")}
        </p>
        {textError && (
          <p id="reason-error" className="text-sm text-destructive">
            {t("textError")}
          </p>
        )}
      </div>
      <Options legend={t("length")} name="minutes" options={lengths} chosen={state?.minutes ?? "30"} inline />
      <p className="rounded-md bg-muted px-3 py-2 text-sm">{t("lapse")}</p>
      <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
        <Button asChild variant="outline" className="min-h-touch">
          <a href={ADMIN_PATH}>{t("cancel")}</a>
        </Button>
        <Button type="submit" className="min-h-touch" disabled={pending} aria-busy={pending || undefined}>
          {pending ? t("submitting") : t("submit")}
        </Button>
      </div>
    </form>
  );
}
