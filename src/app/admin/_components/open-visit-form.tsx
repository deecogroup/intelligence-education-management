"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { openSupportVisit, type OpenVisitState } from "../actions";

export function OpenVisitForm({ id, minutes }: { id: string; minutes: number }) {
  const t = useTranslations("supportAdmin.openVisit");
  const [state, action, pending] = useActionState<OpenVisitState, FormData>(openSupportVisit, undefined);
  const errors = { refused: t("codeError"), too_many_attempts: t("tooMany"), center_not_active: t("notActive"), other_visit_open: t("otherVisit") };
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="id" value={id} />
      <div className="flex flex-col gap-2">
        <Label htmlFor="code">{t("code")}</Label>
        <Input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={9}
          aria-describedby="code-hint"
          aria-invalid={state?.error === "refused" || undefined}
          required
        />
        <p id="code-hint" className="text-sm text-muted-foreground">
          {t("codeHint")}
        </p>
        {state && !pending && (
          <p role="alert" className="text-sm text-destructive" data-testid="open-visit-error">
            {errors[state.error]}
          </p>
        )}
      </div>
      <p className="rounded-md border border-warning bg-warning/10 px-3 py-2 text-sm">{t("clock", { n: minutes })}</p>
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
