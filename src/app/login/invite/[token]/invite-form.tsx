"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { acceptInvitationAction, type AcceptInvitationState } from "./actions";

const ERROR_KEYS = { too_short: "tooShort", too_long: "tooLong", mismatch: "mismatch", unavailable: "unavailable" } as const;

/** The set-password form. Posts to the Server Action; the token travels in a hidden field. */
export function InviteForm({ token, min, max }: { token: string; min: number; max: number }) {
  const t = useTranslations("staffInvitation");
  const [state, action, pending] = useActionState<AcceptInvitationState, FormData>(acceptInvitationAction, undefined);
  const error = state ? t(`errors.${ERROR_KEYS[state.error]}`, { min, max }) : null;
  return (
    <form className="flex flex-col gap-4" action={action}>
      <input type="hidden" name="token" value={token} />
      {error && (
        <p
          role="alert"
          data-testid="invite-error"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">{t("password")}</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={min}
          maxLength={max}
          required
          aria-describedby="password-hint"
          aria-invalid={error ? true : undefined}
        />
        <p id="password-hint" className="text-xs text-muted-foreground">
          {t("passwordHint", { min, max })}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="confirm">{t("confirm")}</Label>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" maxLength={max} required />
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
        {pending ? t("submitting") : t("submit")}
      </Button>
    </form>
  );
}
