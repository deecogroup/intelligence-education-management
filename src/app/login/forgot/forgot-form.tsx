"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LOGIN_PATH } from "@/lib/auth/config";
import { requestPasswordResetAction, type ForgotPasswordState } from "./actions";

/** Asks for the email; after sending, the same neutral notice whatever the address is. */
export function ForgotForm({ validity }: { validity: string }) {
  const t = useTranslations("passwordReset.forgot");
  const [state, action, pending] = useActionState<ForgotPasswordState, FormData>(requestPasswordResetAction, undefined);
  const backLink = (
    <Link
      href={LOGIN_PATH}
      className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4"
    >
      {t("backToSignIn")}
    </Link>
  );
  if (state?.step === "sent") {
    return (
      <div className="flex flex-col gap-6">
        <div
          role="status"
          data-testid="forgot-sent"
          className="rounded-md border border-primary/30 bg-primary/5 px-3 py-3 text-sm"
        >
          <p className="font-medium">{t("sent.title")}</p>
          <p className="mt-1">{t("sent.body", { validity })}</p>
        </div>
        {backLink}
      </div>
    );
  }
  const error = state?.step === "form" ? t("errors.invalid") : null;
  return (
    <div className="flex flex-col gap-6">
      <form className="flex flex-col gap-4" action={action}>
        {error && (
          <p
            role="alert"
            data-testid="forgot-error"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        <div className="flex flex-col gap-2">
          <Label htmlFor="email">{t("email")}</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            inputMode="email"
            maxLength={254}
            required
            aria-invalid={error ? true : undefined}
          />
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
          {pending ? t("submitting") : t("submit")}
        </Button>
      </form>
      {backLink}
    </div>
  );
}
