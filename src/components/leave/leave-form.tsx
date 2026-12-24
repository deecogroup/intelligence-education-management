"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { previewLeaveAction, submitLeaveAction } from "@/features/leave/actions";
import { LEAVE_REASON_MAX_LENGTH, type LeavePreview } from "@/features/leave/types";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { leaveRangeText } from "@/features/leave/format";
import { DateInput } from "@/components/ui/date-input";
import { isIsoDate } from "@/lib/format/date-time-input";
import { TimeInput } from "@/components/ui/time-input";

// The teacher's leave form (issue #104 AC1, AC7). Phone-first, one column, one-handed: big
// controls, the main action at the bottom. Step 1 fills the days (whole or part days) and the
// reason; "Xem các buổi bị ảnh hưởng" asks the server which sessions the leave covers, grouped by
// branch; step 2 shows them and sends. Any change goes back to step 1.
type Scope = "whole" | "part";

function ErrorBox({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid={testId}>
      {children}
    </div>
  );
}

export function LeaveForm({ today, timeZone }: { today: string; timeZone: string }) {
  const t = useTranslations("leave");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState(today);
  const [scope, setScope] = useState<Scope>("whole");
  const [startsTime, setStartsTime] = useState("");
  const [endsTime, setEndsTime] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<LeavePreview | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  const range = () => ({
    startsOn,
    endsOn,
    startsTime: scope === "part" && startsTime ? startsTime : null,
    endsTime: scope === "part" && endsTime ? endsTime : null,
  });
  const edited = () => {
    setPreview(null);
    setError(null);
    setFieldErrors({});
  };
  const showError = (err: AppError) => {
    setPreview(null);
    const fields = err.fields ?? {};
    if (Object.keys(fields).length > 0) setFieldErrors(fields);
    else setError(err);
  };

  function runPreview() {
    setError(null);
    setFieldErrors({});
    startTransition(async () => {
      try {
        const result = await previewLeaveAction(range());
        if (!result.ok) return showError(result.error);
        setPreview(result.data);
      } catch {
        setError({ code: "internal" });
      }
    });
  }

  function runSubmit() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await submitLeaveAction({ ...range(), reason: reason.trim() || null });
        if (!result.ok) return showError(result.error);
        toast.success(t("form.submitted"));
        // The route may be kept alive in the background: start the next request from a clean form.
        setPreview(null);
        setStartsOn(today);
        setEndsOn(today);
        setScope("whole");
        setStartsTime("");
        setEndsTime("");
        setReason("");
        router.push("/teacher/leave");
      } catch {
        setError({ code: "internal" });
      }
    });
  }

  const dateError = Boolean(fieldErrors.startsOn || fieldErrors.endsOn);
  const timeError = Boolean(fieldErrors.startsTime || fieldErrors.endsTime);
  const fmtTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
  const fmtDay = (iso: string) => formatDate(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      data-testid="leave-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (preview) runSubmit();
        else runPreview();
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-from`}>{t("form.from")}</Label>
          <DateInput id={`${ids}-from`} value={startsOn} required onValueChange={(v) => { setStartsOn(v); if (isIsoDate(v) && (endsOn === "" || (isIsoDate(endsOn) && v > endsOn))) setEndsOn(v); edited(); }} aria-invalid={dateError || undefined} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-to`}>{t("form.to")}</Label>
          <DateInput id={`${ids}-to`} value={endsOn} min={startsOn} required onValueChange={(v) => { setEndsOn(v); edited(); }} aria-invalid={dateError || undefined} />
        </div>
      </div>
      {dateError && (
        <p role="alert" className="text-sm text-destructive" data-testid="leave-date-error">
          {t("form.dateError")}
        </p>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t("form.scope")}</legend>
        {(["whole", "part"] as const).map((s) => (
          <label key={s} className="flex min-h-touch cursor-pointer items-center gap-3 rounded-md border px-3 py-2 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
            <input type="radio" name={`${ids}-scope`} className="size-5 accent-[var(--primary)]" checked={scope === s} onChange={() => { setScope(s); edited(); }} />
            <span className="text-base">{t(s === "whole" ? "form.wholeDays" : "form.partDay")}</span>
          </label>
        ))}
      </fieldset>

      {scope === "part" && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-st`}>{t("form.startsTime")}</Label>
              <TimeInput id={`${ids}-st`} value={startsTime} onValueChange={(v) => { setStartsTime(v); edited(); }} aria-invalid={timeError || undefined} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-et`}>{t("form.endsTime")}</Label>
              <TimeInput id={`${ids}-et`} value={endsTime} onValueChange={(v) => { setEndsTime(v); edited(); }} aria-invalid={timeError || undefined} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("form.timesHint")}</p>
          {timeError && (
            <p role="alert" className="text-sm text-destructive" data-testid="leave-time-error">
              {t("form.timeError")}
            </p>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${ids}-reason`}>{t("form.reason")}</Label>
        <Textarea id={`${ids}-reason`} value={reason} maxLength={LEAVE_REASON_MAX_LENGTH} onChange={(e) => { setReason(e.target.value); setError(null); }} aria-describedby={`${ids}-reason-hint`} />
        <p id={`${ids}-reason-hint`} className="text-xs text-muted-foreground">
          {t("form.reasonHint")}
        </p>
      </div>

      {preview && (
        <section className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3" data-testid="leave-preview" aria-label={t("preview.title")}>
          <h2 className="text-base font-semibold">{t("preview.title")}</h2>
          <p className="text-sm text-muted-foreground">{leaveRangeText(range())}</p>
          {preview.homeBranchOnly ? (
            <p className="text-sm" data-testid="leave-preview-home-only">
              {t("preview.homeOnly", { branch: preview.homeBranch.branchName })}
            </p>
          ) : (
            <>
              <p className="text-sm font-medium" data-testid="leave-preview-total">
                {t("preview.total", { count: preview.sessionTotal })}. {t("preview.goesTo", { count: preview.branches.length })}
              </p>
              {preview.branches.map((b) => (
                <div key={b.branchId} className="flex flex-col gap-1" data-testid="leave-preview-branch" data-branch-id={b.branchId}>
                  <h3 className="text-sm font-semibold">{t("preview.branch", { branch: b.branchName, count: b.sessions.length })}</h3>
                  <ul className="flex flex-col gap-1">
                    {b.sessions.map((s) => (
                      <li key={s.classSessionId} className="rounded border bg-background p-2 text-sm break-words" data-testid="leave-preview-session">
                        {t("preview.session", {
                          date: fmtDay(s.startsAt),
                          start: fmtTime(s.startsAt),
                          end: fmtTime(s.endsAt),
                          code: s.classCode ?? "–",
                          name: s.className ?? t("preview.classHidden"),
                        })}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {preview.sessionTotal > preview.branches.reduce((n, b) => n + b.sessions.length, 0) && (
                <p className="text-xs text-muted-foreground">{t("preview.more", { shown: preview.branches.reduce((n, b) => n + b.sessions.length, 0), total: preview.sessionTotal })}</p>
              )}
            </>
          )}
          {preview.overlapping.length > 0 && (
            <div role="status" className="flex flex-col gap-1 rounded-md border border-warning/50 bg-warning/15 p-2 text-sm" data-testid="leave-preview-overlap">
              <p className="font-medium">{t("preview.overlapTitle")}</p>
              <p>{t("preview.overlapBody")}</p>
              <ul>
                {preview.overlapping.map((o) => (
                  <li key={o.leaveRequestId}>{t("preview.overlapItem", { range: leaveRangeText({ startsOn: o.startsOn, endsOn: o.endsOn, startsTime: null, endsTime: null }) })}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {error && <ErrorBox testId="leave-error">{te(error.code as never)}</ErrorBox>}

      <div className="flex flex-col gap-2">
        {preview ? (
          <>
            <Button type="submit" size="lg" className="w-full" disabled={pending} data-testid="leave-submit">
              {pending ? t("form.submitting") : t("form.submit")}
            </Button>
            <Button type="button" size="lg" variant="outline" className="w-full" disabled={pending} onClick={edited}>
              {t("form.edit")}
            </Button>
          </>
        ) : (
          <Button type="submit" size="lg" className="w-full" disabled={pending} data-testid="leave-preview-button">
            {pending ? t("form.previewing") : t("form.preview")}
          </Button>
        )}
      </div>
    </form>
  );
}
