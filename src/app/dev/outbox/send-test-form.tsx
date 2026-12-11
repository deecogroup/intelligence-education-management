"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { sendTestCode, type SendTestState } from "./actions";

/** A generated fake number (0100…): the fake channel accepts any valid phone. */
const DEFAULT_PHONE = "0100000001";

export function SendTestForm() {
  const t = useTranslations("devOutbox");
  const [state, action, pending] = useActionState<SendTestState, FormData>(sendTestCode, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="flex flex-1 flex-col gap-1.5">
          <Label htmlFor="outbox-phone">{t("phone")}</Label>
          <Input id="outbox-phone" name="phone" inputMode="tel" defaultValue={DEFAULT_PHONE} aria-describedby="outbox-hint" />
          <p id="outbox-hint" className="text-muted-foreground text-xs">
            {t("sendTestHint")}
          </p>
        </div>
        <Button type="submit" disabled={pending} className="sm:mt-6">
          {t("sendTest")}
        </Button>
      </div>
      {state && (
        <p role="status" className="text-sm" data-testid="outbox-result" data-result={state.result}>
          {t(`result.${state.result}`)}
        </p>
      )}
    </form>
  );
}
