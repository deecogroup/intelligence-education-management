"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { normalizeReason } from "@/features/makeup-credits/schemas";
import { EXCEPTION_REASON_MAX, GRANTABLE_DAYS, type GrantableMark } from "@/features/makeup-credits/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { grantMakeupExceptionAction } from "../actions";

// Manager's "grant an exception" form (issue #125 AC4): an absent mark without a credit and a
// required reason (1 to 500 characters). Shown only to the owner and branch managers.
export function GrantMakeupForm({ marks }: { marks: GrantableMark[] }) {
  const t = useTranslations("makeupCredits.grant");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [attendanceId, setAttendanceId] = useState("");
  const [reason, setReason] = useState("");
  const [markError, setMarkError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [formError, setFormError] = useState<AppError | null>(null);
  const [done, setDone] = useState(false);

  function submit() {
    if (inFlight.current) return;
    const text = normalizeReason(reason);
    setMarkError(attendanceId ? null : t("markRequired"));
    setReasonError(text === "" ? te("makeup.reason_required") : null);
    if (!attendanceId || text === "") return;
    inFlight.current = true;
    setFormError(null);
    setDone(false);
    startTransition(async () => {
      let result: Result<{ creditId: string }>;
      try {
        result = await grantMakeupExceptionAction({ attendanceId, reason: text });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setDone(true);
        setAttendanceId("");
        setReason("");
        router.refresh();
        return;
      }
      if (result.error.code === "makeup.reason_required") setReasonError(te("makeup.reason_required"));
      else setFormError(result.error);
    });
  }

  if (marks.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="makeup-grant-none">
        {t("none", { days: GRANTABLE_DAYS })}
      </p>
    );
  }

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      noValidate
      data-testid="makeup-grant-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-mark`}>{t("mark")}</Label>
        <Select
          value={attendanceId}
          onValueChange={(v) => {
            setAttendanceId(v);
            setMarkError(null);
            setDone(false);
          }}
        >
          <SelectTrigger id={`${ids}-mark`} aria-invalid={markError ? true : undefined} data-testid="makeup-grant-mark">
            <SelectValue placeholder={t("markPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {marks.map((m) => (
              <SelectItem key={m.attendanceId} value={m.attendanceId}>
                {t("markOption", { date: formatDate(m.missedOn), className: m.className, course: m.courseName })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {markError ? (
          <p className="text-sm text-destructive" role="alert">
            {markError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-reason`}>{t("reason")}</Label>
        <Textarea
          id={`${ids}-reason`}
          rows={3}
          maxLength={EXCEPTION_REASON_MAX}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setReasonError(null);
            setDone(false);
          }}
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={`${ids}-reason-help`}
          data-testid="makeup-grant-reason"
        />
        <p className={reasonError ? "text-sm text-destructive" : "text-xs text-muted-foreground"} id={`${ids}-reason-help`} role={reasonError ? "alert" : undefined}>
          {reasonError ?? t("reasonHint")}
        </p>
      </div>
      {formError ? (
        <p className="text-sm text-destructive" role="alert" data-testid="makeup-grant-error">
          {formError.code === "auth.forbidden" ? t("forbidden") : te(formError.code as never)}
        </p>
      ) : null}
      {done ? (
        <p className="text-sm font-medium" role="status" data-testid="makeup-grant-done">
          {t("done")}
        </p>
      ) : null}
      <div>
        <Button type="submit" className="h-touch w-full sm:w-auto md:h-10" disabled={pending} data-testid="makeup-grant-submit">
          {pending ? t("submitting") : t("submit")}
        </Button>
      </div>
    </form>
  );
}
