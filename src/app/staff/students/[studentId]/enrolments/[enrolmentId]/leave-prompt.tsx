"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { LeavingReason } from "@/db/schema";
import { LEAVING_REASONS } from "@/db/schema";
import { REFUND_TEXT_MAX } from "@/features/refunds/form";
import type { AppError, Result } from "@/lib/errors";
import { markStudentLeftAction } from "../../../actions";

// AC4: after a refund ended the student's last active enrolment, ask whether the student has left
// and why. "Not yet" only closes the question on this screen (the student stays as they are); it
// comes back on the next visit while the student has no active enrolment.

export function LeavePrompt({ studentId, version }: { studentId: string; version: number }) {
  const t = useTranslations("refunds.leave");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [hidden, setHidden] = useState(false);
  const [reason, setReason] = useState<LeavingReason | "">("");
  const [note, setNote] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [formError, setFormError] = useState<AppError | null>(null);
  const [saved, setSaved] = useState(false);

  if (hidden) return null;
  if (saved) {
    return (
      <p className="text-sm font-medium" role="status" data-testid="leave-done">
        {t("done")}
      </p>
    );
  }

  function submit() {
    if (inFlight.current) return;
    if (reason === "") {
      setReasonError(te("validation.required"));
      return;
    }
    inFlight.current = true;
    setReasonError(null);
    setFormError(null);
    startTransition(async () => {
      let result: Result<{ studentId: string }>;
      try {
        result = await markStudentLeftAction({ studentId, version, leavingReason: reason, note: note.trim() === "" ? null : note.trim() });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setSaved(true);
        router.refresh();
        return;
      }
      setFormError(result.error);
    });
  }

  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      data-testid="leave-prompt"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="text-sm font-semibold">{t("title")}</h3>
      <p className="text-sm text-muted-foreground">{t("body")}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-reason`}>{t("reason")}</Label>
        <Select value={reason} onValueChange={(v) => setReason(v as LeavingReason)}>
          <SelectTrigger id={`${ids}-reason`} aria-invalid={reasonError ? true : undefined} data-testid="leave-reason">
            <SelectValue placeholder={t("reasonPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {LEAVING_REASONS.map((r) => (
              <SelectItem key={r} value={r}>
                {t(`reasons.${r}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {reasonError ? <p className="text-sm text-destructive">{reasonError}</p> : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
        <Textarea id={`${ids}-note`} rows={2} maxLength={REFUND_TEXT_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {formError ? (
        <p className="text-sm text-destructive" role="alert" data-testid="leave-error">
          {te(formError.code as never)}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="leave-yes">
          {pending ? t("saving") : t("yes")}
        </Button>
        <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setHidden(true)} data-testid="leave-no">
          {t("no")}
        </Button>
      </div>
    </form>
  );
}
