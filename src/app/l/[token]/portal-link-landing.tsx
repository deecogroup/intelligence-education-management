"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PORTAL_CODE_TTL_MINUTES, PORTAL_SIGN_IN_PATH } from "@/lib/auth/config";
import { PortalSignInForm } from "@/app/portal/sign-in/portal-sign-in-form";
import { portalLinkStep, type PortalLinkState } from "./actions";

const REFUSED_TITLE_KEY = {
  not_found: "notFound",
  unavailable: "unavailable",
  rate_limited: "rateLimited",
} as const;

/**
 * The page a message link opens (issue #79). Opening it changes nothing: a chat app's preview
 * fetches this page too, so the link is only used up by the button (a POST). The token is in the
 * form because it is already in the address; the phone number never is: after a used or expired
 * link the page shows the number masked and the server reads the full number from the link.
 */
export function PortalLinkLanding({ token }: { token: string }) {
  const [state, action, pending] = useActionState<PortalLinkState, FormData>(portalLinkStep, undefined);
  const t = useTranslations("portalLink");
  const tSignIn = useTranslations("portalSignIn");

  if (state?.step === "refused") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">
              {t(`${REFUSED_TITLE_KEY[state.error]}.title`)}
            </h1>
          </CardTitle>
          <CardDescription data-testid="portal-link-refused" data-reason={state.error}>
            {state.error === "not_found"
              ? t("notFound.body")
              : state.error === "unavailable"
                ? t("unavailable.body")
                : tSignIn("errors.rate_limited")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild size="lg" className="w-full">
            <Link href={PORTAL_SIGN_IN_PATH}>{t("toSignIn")}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (state?.step === "sign_in") {
    const { masked, phase, notice, error, resent } = state;
    const notices =
      notice === "cannot_sign_in" ? tSignIn("errors.not_allowed") : notice ? t(`notices.${notice}`) : null;
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">{tSignIn("title")}</h1>
          </CardTitle>
          <CardDescription>{tSignIn("subtitle")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {notices && (
            <p
              role="status"
              data-testid="portal-link-notice"
              data-notice={notice}
              className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
            >
              {notices}
            </p>
          )}
          {masked === null ? (
            <PortalSignInForm />
          ) : (
            <div className="flex flex-col gap-4">
              {error && (
                <p
                  role="alert"
                  data-testid="portal-sign-in-error"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                  {tSignIn(`errors.${error}`)}
                </p>
              )}
              {phase === "send" ? (
                <form className="flex flex-col gap-4" action={action}>
                  <input type="hidden" name="token" value={token} />
                  <input type="hidden" name="intent" value="request" />
                  <p className="text-sm text-muted-foreground" data-testid="portal-link-phone">
                    {t("send.description")}
                  </p>
                  <Button
                    type="submit"
                    size="lg"
                    className="w-full"
                    disabled={pending}
                    aria-busy={pending || undefined}
                  >
                    {pending ? tSignIn("phoneStep.submitting") : t("send.submit", { masked })}
                  </Button>
                </form>
              ) : (
                <>
                  <form className="flex flex-col gap-4" action={action}>
                    <input type="hidden" name="token" value={token} />
                    <input type="hidden" name="intent" value="verify" />
                    <p id="portal-code-sent" className="text-sm text-muted-foreground" data-testid="portal-code-sent">
                      {t("code.description", {
                        masked,
                        minutes: PORTAL_CODE_TTL_MINUTES,
                      })}
                    </p>
                    {!error && resent && (
                      <p role="status" className="text-sm">
                        {tSignIn("codeStep.resent")}
                      </p>
                    )}
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="code">{tSignIn("codeStep.code")}</Label>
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
                        aria-describedby="portal-code-sent"
                      />
                    </div>
                    <Button
                      type="submit"
                      size="lg"
                      className="w-full"
                      disabled={pending}
                      aria-busy={pending || undefined}
                    >
                      {pending ? tSignIn("codeStep.submitting") : tSignIn("codeStep.submit")}
                    </Button>
                  </form>
                  <form action={action}>
                    <input type="hidden" name="token" value={token} />
                    <input type="hidden" name="intent" value="request" />
                    <input type="hidden" name="resend" value="1" />
                    <Button type="submit" variant="ghost" className="min-h-touch" disabled={pending}>
                      {tSignIn("codeStep.resend")}
                    </Button>
                  </form>
                </>
              )}
              <Link
                href={PORTAL_SIGN_IN_PATH}
                className="min-h-touch inline-flex items-center text-sm text-muted-foreground underline underline-offset-4"
              >
                {t("otherNumber")}
              </Link>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="text-xl">{t("continue.title")}</h1>
        </CardTitle>
        <CardDescription>{t("continue.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="intent" value="continue" />
          <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
            {pending ? t("continue.submitting") : t("continue.submit")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
