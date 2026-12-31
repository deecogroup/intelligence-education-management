"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminSignIn, type AdminSignInState } from "./actions";

export function AdminSignInForm() {
  const t = useTranslations("supportAdmin.signIn");
  const [state, action, pending] = useActionState<AdminSignInState, FormData>(adminSignIn, undefined);
  return (
    <>
      {state && (
        <p
          role="alert"
          data-testid="admin-sign-in-error"
          className={
            state.error === "too_many_attempts"
              ? "rounded-md border border-warning bg-warning/10 px-3 py-2 text-sm"
              : "rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          }
        >
          {state.error === "too_many_attempts" ? t("locked") : t("error")}
        </p>
      )}
      <form action={action} className="flex flex-col gap-4 rounded-lg border bg-card p-4 shadow-sm md:p-6">
        <div className="flex flex-col gap-2">
          <Label htmlFor="email">{t("email")}</Label>
          <Input id="email" name="email" type="email" autoComplete="username" inputMode="email" maxLength={254} defaultValue={state?.email} required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="password">{t("password")}</Label>
          <Input id="password" name="password" type="password" autoComplete="current-password" maxLength={128} required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="code">{t("code")}</Label>
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={9} aria-describedby="code-hint" required />
          <p id="code-hint" className="text-sm text-muted-foreground">
            {t("codeHint")}
          </p>
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
          {pending ? t("submitting") : t("submit")}
        </Button>
      </form>
    </>
  );
}
