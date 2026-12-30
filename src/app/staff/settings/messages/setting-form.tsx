"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import type { MessageSendingMode, MessageType } from "@/db/schema";
import type { AppError } from "@/lib/errors";
import { saveMessageSettingAction } from "./actions";
import { nativeSelect } from "@/components/ui/native-select";

/**
 * Sending mode and on/off of one message type (issue #130 AC3). Saves with the version it loaded
 * (a stale form is refused); a change applies to messages created from then on.
 */
export function SettingForm({
  type,
  sendingMode,
  enabled,
  version,
  automaticOnly,
}: {
  type: MessageType;
  sendingMode: MessageSendingMode;
  enabled: boolean;
  version: number | null;
  /** A type the database never holds for approval (#678): no mode to choose. */
  automaticOnly: boolean;
}) {
  const t = useTranslations("messageSettings.setting");
  const te = useTranslations("errors");
  const [mode, setMode] = useState(sendingMode);
  const [on, setOn] = useState(enabled);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, start] = useTransition();
  const modeId = useId();
  const dirty = mode !== sendingMode || on !== enabled;

  const submit = () =>
    start(async () => {
      setError(null);
      let result;
      try {
        result = await saveMessageSettingAction({ type, sendingMode: mode, enabled: on, expectedVersion: version });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("saved"));
    });

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      data-testid={`setting-form-${type}`}
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,16rem)_auto] sm:items-end">
        {automaticOnly ? null : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={modeId}>{t("mode")}</Label>
            <select id={modeId} value={mode} onChange={(e) => setMode(e.target.value as MessageSendingMode)} className={nativeSelect} data-testid="setting-mode" disabled={pending}>
              <option value="automatic">{t("automatic")}</option>
              <option value="staff_approval">{t("staff_approval")}</option>
            </select>
          </div>
        )}
        <label className="flex min-h-touch items-center gap-3 text-sm md:min-h-10">
          <input type="checkbox" role="switch" className="size-5 accent-primary" checked={on} disabled={pending} onChange={(e) => setOn(e.target.checked)} data-testid="setting-enabled" />
          {on ? t("on") : t("off")}
        </label>
      </div>
      <p className="text-sm text-muted-foreground">{t(automaticOnly ? "hintAutomaticOnly" : mode === "staff_approval" ? "hintApproval" : "hintAutomatic")}</p>
      <p className="text-sm text-muted-foreground">{t("appliesFromNow")}</p>
      {error ? (
        <p role="alert" className="text-sm text-destructive" data-testid="setting-error">
          {te(error.code as never)}
        </p>
      ) : null}
      <div>
        <Button type="submit" className="h-touch md:h-10" disabled={pending || !dirty} data-testid="setting-save">
          {pending ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}
