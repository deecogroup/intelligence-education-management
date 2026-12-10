"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import type { ClassSessionView } from "@/features/classes/service";
import { CLASH_OVERRIDE_REASON_CODES, type ClashOverrideReasonCode } from "@/features/clashes/types";
import type { AppError } from "@/lib/errors";
import { clearSessionFlagAction } from "./actions";

/** Flagged sessions of the class and what the flag clearing needs (#102): the problems per session id. */
export type FlagClearOptions = { problems: Record<string, string[]>; canOverride: boolean };

/** Problems that need an override from an allowed role to keep the session (teacher or student clash). */
const NEEDS_OVERRIDE = ["teacher", "student"];

export function FlagProblems({ problems }: { problems: string[] }) {
  const t = useTranslations("holidays.replan.problems");
  if (problems.length === 0) return null;
  return <span className="text-xs text-muted-foreground">{problems.map((p) => t(p as never)).join(", ")}</span>;
}

/** "Đã xử lý": the session is checked again; a teacher or student clash still there needs a reason from a manager. */
export function FlagClearDialog({ session, options, onClose }: { session: ClassSessionView; options: FlagClearOptions; onClose: () => void }) {
  const t = useTranslations("classes.flag");
  const tr = useTranslations("classes.clash.reasons");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState<ClashOverrideReasonCode | "">("");
  const [error, setError] = useState<AppError | null>(null);
  const problems = options.problems[session.id] ?? [];
  const needsOverride = problems.some((p) => NEEDS_OVERRIDE.includes(p));

  function confirm() {
    if (needsOverride && options.canOverride && !reason) return setError({ code: "validation.invalid", fields: { reason: "validation.invalid" } });
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await clearSessionFlagAction({ id: session.id, version: session.version, ...(needsOverride && reason ? { clashOverride: { reasonCode: reason } } : {}) });
      } catch {
        result = { ok: false as const, error: { code: "internal" } as AppError };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("done"));
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-testid="flag-clear-dialog">
        <DialogHeader>
          <DialogTitle>{t("clearTitle", { n: session.sequenceNo })}</DialogTitle>
          <DialogDescription>{t("clearDescription")}</DialogDescription>
        </DialogHeader>
        {needsOverride &&
          (options.canOverride ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm">{t("needsReason")}</p>
              <Label htmlFor="flag-reason">{t("reason")}</Label>
              <Select value={reason} onValueChange={(v) => setReason(v as ClashOverrideReasonCode)}>
                <SelectTrigger id="flag-reason" data-testid="flag-reason">
                  <SelectValue placeholder={t("reasonPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {CLASH_OVERRIDE_REASON_CODES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {tr(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {error?.fields?.reason && <p className="text-xs text-destructive">{t("reasonRequired")}</p>}
            </div>
          ) : (
            <p className="text-sm">{t("managerOnly")}</p>
          ))}
        {error && !error.fields?.reason && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {error.code === "internal" ? te("internal" as never) : te(error.code as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button type="button" onClick={confirm} disabled={pending || (needsOverride && !options.canOverride)} data-testid="flag-clear-confirm">
            {pending ? t("confirming") : t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
