"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { findSupportCenter, type FindCenterState } from "../actions";

export function FindCenterForm() {
  const t = useTranslations("supportAdmin.home");
  const [state, action, pending] = useActionState<FindCenterState, FormData>(findSupportCenter, undefined);
  return (
    <div className="flex flex-col gap-3">
      <form action={action} className="flex flex-col gap-2">
        <Label htmlFor="subdomain">{t("address")}</Label>
        <Input
          id="subdomain"
          name="subdomain"
          defaultValue={state?.typed}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={63}
          aria-describedby="subdomain-hint"
          required
        />
        <p id="subdomain-hint" className="text-sm text-muted-foreground">
          {t("findHint")}
        </p>
        <div>
          <Button type="submit" variant="outline" className="min-h-touch" disabled={pending} aria-busy={pending || undefined}>
            {pending ? t("searching") : t("search")}
          </Button>
        </div>
      </form>
      {state && !pending && !state.found && (
        <p role="status" className="rounded-md border border-warning bg-warning/10 px-3 py-2 text-sm">
          {t("notFound")}
        </p>
      )}
      {state?.found && !pending && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3" data-testid="found-center">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2">
              <strong className="break-words">{state.found.name}</strong>
              <Badge variant="success">{t("active")}</Badge>
            </p>
            <p className="text-sm text-muted-foreground">{state.found.subdomain}</p>
          </div>
          <Button asChild className="min-h-touch">
            <a href={`${ADMIN_PATH}/request/${state.found.subdomain}`}>{t("request")}</a>
          </Button>
        </div>
      )}
    </div>
  );
}
