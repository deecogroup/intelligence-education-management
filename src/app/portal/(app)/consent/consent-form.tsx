"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CONSENT_SCOPES } from "@/db/schema";
import { recordPortalConsentAction } from "./actions";

type Item = { studentId: string; fullName: string };

// One card per child, one Đồng ý / Không đồng ý choice per scope, nothing pre-selected (AC2).
// The browser requires every choice (radio `required`); the server checks again.
export function ConsentForm({ items }: { items: Item[] }) {
  const t = useTranslations("portalConsent");
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<"failed" | null>(null);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const answers = items.map((c) => ({
          studentId: c.studentId,
          ...Object.fromEntries(CONSENT_SCOPES.map((s) => [s, String(f.get(`${c.studentId}:${s}`) ?? "")])),
        }));
        setError(null);
        startTransition(async () => {
          // On success the action redirects (portal home, or sign-in when nothing is left).
          const r = await recordPortalConsentAction({ answers });
          if (r && !r.ok) setError("failed");
        });
      }}
    >
      {items.map((c) => (
        <Card key={c.studentId} data-testid="consent-child">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base">{t("child", { name: c.fullName })}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {CONSENT_SCOPES.map((s) => {
              const name = `${c.studentId}:${s}`;
              const descId = `${ids}-${c.studentId}-${s}`;
              return (
                <fieldset key={s} className="flex flex-col gap-2" aria-describedby={descId}>
                  <legend className="text-sm font-medium">{t(`scopes.${s}.label`)}</legend>
                  <p id={descId} className="text-sm text-muted-foreground">
                    {t(`scopes.${s}.description`)}
                  </p>
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    {(["granted", "withdrawn"] as const).map((d) => (
                      <label key={d} className="min-h-touch flex items-center gap-2 text-sm">
                        <input type="radio" name={name} value={d} required className="size-5" />
                        {d === "granted" ? t("agree") : t("decline")}
                      </label>
                    ))}
                  </div>
                  {s === "portal" && <p className="text-xs text-muted-foreground">{t("portalDeclineNote")}</p>}
                </fieldset>
              );
            })}
          </CardContent>
        </Card>
      ))}
      {error && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {t(error)}
        </p>
      )}
      <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
        {pending ? t("submitting") : t("submit")}
      </Button>
    </form>
  );
}
