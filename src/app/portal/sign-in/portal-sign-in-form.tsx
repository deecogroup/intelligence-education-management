"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { portalSignInStep, type PortalSignInState } from "@/lib/auth/portal/actions";
import { PORTAL_CODE_TTL_MINUTES } from "@/lib/auth/config";
import { formatVnPhone } from "@/lib/phone";

/**
 * Two steps on one page: phone number, then the 6-digit code. The phone travels in the form
 * body, never in the URL. Works before JavaScript loads (plain form posts to Server Actions).
 */
export function PortalSignInForm() {
  const [state, action, pending] = useActionState<PortalSignInState, FormData>(portalSignInStep, undefined);
  // "Change number" goes back to step 1 until the next answer arrives.
  const [editingPhoneFor, setEditingPhoneFor] = useState<PortalSignInState>(undefined);
  const editing = editingPhoneFor !== undefined && editingPhoneFor === state;

  if (state?.step === "code" && !editing) {
    return (
      <CodeStep
        phone={state.phone}
        error={state.error}
        resent={state.resent}
        action={action}
        pending={pending}
        onChangePhone={() => setEditingPhoneFor(state)}
      />
    );
  }
  return (
    <PhoneStep
      error={!editing && state?.step === "phone" ? state.error : undefined}
      defaultPhone={state?.phone}
      action={action}
      pending={pending}
      focus={editing}
    />
  );
}

const ERROR_ID = "portal-sign-in-error";

function ErrorMessage({ text }: { text: string }) {
  return (
    <p
      id={ERROR_ID}
      role="alert"
      data-testid="portal-sign-in-error"
      className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {text}
    </p>
  );
}

function PhoneStep({
  error,
  defaultPhone,
  action,
  pending,
  focus,
}: {
  error?: string;
  defaultPhone?: string;
  action: (fd: FormData) => void;
  pending: boolean;
  /** Back from the code step ("change number"): put the cursor in the phone field. */
  focus?: boolean;
}) {
  const t = useTranslations("portalSignIn");
  return (
    <form className="flex flex-col gap-4" action={action}>
      <input type="hidden" name="intent" value="request" />
      <p className="text-sm text-muted-foreground">{t("phoneStep.description")}</p>
      {error && <ErrorMessage text={t(`errors.${error}`)} />}
      <div className="flex flex-col gap-2">
        <Label htmlFor="phone">{t("phoneStep.phone")}</Label>
        <Input
          id="phone"
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={32}
          required
          defaultValue={defaultPhone}
          placeholder={t("phoneStep.phoneHint")}
          autoFocus={focus}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? ERROR_ID : undefined}
        />
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
        {pending ? t("phoneStep.submitting") : t("phoneStep.submit")}
      </Button>
    </form>
  );
}

function CodeStep({
  phone,
  error,
  resent,
  action,
  pending,
  onChangePhone,
}: {
  phone: string;
  error?: string;
  resent?: boolean;
  action: (fd: FormData) => void;
  pending: boolean;
  onChangePhone: () => void;
}) {
  const t = useTranslations("portalSignIn");
  return (
    <div className="flex flex-col gap-4">
      <form className="flex flex-col gap-4" action={action}>
        <input type="hidden" name="intent" value="verify" />
        <p id="portal-code-sent" className="text-sm text-muted-foreground" data-testid="portal-code-sent">
          {t("codeStep.description", { phone: formatVnPhone(phone), minutes: PORTAL_CODE_TTL_MINUTES })}
        </p>
        {error && <ErrorMessage text={t(`errors.${error}`)} />}
        {!error && resent && (
          <p role="status" className="text-sm">
            {t("codeStep.resent")}
          </p>
        )}
        <input type="hidden" name="phone" value={phone} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="code">{t("codeStep.code")}</Label>
          <Input
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]*"
            maxLength={8}
            required
            autoFocus
            className="font-mono text-lg tracking-widest"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${ERROR_ID} portal-code-sent` : "portal-code-sent"}
          />
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
          {pending ? t("codeStep.submitting") : t("codeStep.submit")}
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <form action={action}>
          <input type="hidden" name="intent" value="request" />
          <input type="hidden" name="phone" value={phone} />
          <input type="hidden" name="resend" value="1" />
          <Button type="submit" variant="ghost" className="min-h-touch" disabled={pending}>
            {t("codeStep.resend")}
          </Button>
        </form>
        <Button type="button" variant="ghost" className="min-h-touch" onClick={onChangePhone} disabled={pending}>
          {t("codeStep.changePhone")}
        </Button>
      </div>
    </div>
  );
}
