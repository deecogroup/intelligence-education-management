"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SetupSecret } from "@/features/support-access/admin/setup";
import { cn } from "@/lib/utils";
import { completeAdminSetup, type AdminSetupState } from "./actions";
import { SetupExpired } from "./setup-expired";

const CARD = "rounded-lg border bg-card shadow-sm";

export function AdminSetupForm({ token, initial }: { token: string; initial: SetupSecret }) {
  const t = useTranslations("supportAdmin.setup");
  const [state, action, pending] = useActionState<AdminSetupState, FormData>(completeAdminSetup, { secret: initial });
  if ("expired" in state) return <SetupExpired title={t("expiredTitle")} body={t("expiredBody")} />;
  const { secret, error } = state;
  return (
    <>
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <form action={action} className="flex flex-col gap-4">
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="sealed" value={secret.sealed} />
        <section className={CARD}>
          <h2 className="border-b px-4 py-3 font-semibold md:px-6">{t("step1")}</h2>
          <div className="flex flex-col gap-2 p-4 md:p-6">
            <Label htmlFor="password">{t("password")}</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={14}
              maxLength={128}
              required
              aria-invalid={error === "password" || undefined}
              aria-describedby="password-hint"
            />
            <p
              id="password-hint"
              role={error === "password" ? "alert" : undefined}
              className={cn("text-sm", error === "password" ? "text-destructive" : "text-muted-foreground")}
            >
              {t("passwordHint")}
            </p>
          </div>
        </section>
        <section className={CARD}>
          <h2 className="border-b px-4 py-3 font-semibold md:px-6">{t("step2")}</h2>
          <div className="flex flex-col gap-4 p-4 md:p-6">
            <p className="text-sm">{t("step2Hint")}</p>
            <div>
              <p className="text-sm font-medium">{t("key")}</p>
              <p data-testid="setup-key" className="mt-1 rounded-md bg-muted px-3 py-2.5 font-mono text-base break-words">
                {secret.secretText}
              </p>
            </div>
            <a href={secret.uri} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "w-full")}>
              {t("open")}
            </a>
            <div className="flex flex-col gap-2">
              <Label htmlFor="code">{t("code")}</Label>
              <Input
                id="code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={9}
                required
                aria-invalid={error === "code" || undefined}
                aria-describedby={error === "code" ? "code-hint code-error" : "code-hint"}
              />
              <p id="code-hint" className="text-sm text-muted-foreground">
                {t("codeHint")}
              </p>
              {error === "code" && (
                <p id="code-error" role="alert" className="text-sm text-destructive">
                  {t("codeError")}
                </p>
              )}
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
              {pending ? t("submitting") : t("submit")}
            </Button>
          </div>
        </section>
      </form>
    </>
  );
}
