"use client";

import { CalendarCheckIcon, CheckIcon, CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { REASON_CHOICES, type ReasonChoice, type Refusal } from "@/features/portal-absence/schema";
import type { PortalAbsencePreview, PortalAbsenceSubmitted } from "@/features/portal-absence/service";
import type { AppError } from "@/lib/errors";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { previewPortalAbsenceAction, submitPortalAbsenceAction } from "./actions";

const SHOWN_FIELDS = ["fromDate", "toDate", "reasonChoice", "reasonNote"];

type Recorded = Extract<PortalAbsenceSubmitted, { kind: "recorded" }>;

// Issue #97: dates (AC1), a reason (quick choice and free text, AC1), the sessions that would be
// missed before confirming (AC2), then the report (AC3) or the refusal asking to contact the
// center (AC4). One column, 44 px targets (AC6). Changing a date drops the preview: the parent
// confirms only what they have seen. The server checks everything again.
export function AbsenceForm({
  studentId,
  childName,
  self,
  today,
  noteMax,
}: {
  studentId: string;
  childName: string;
  /** A student account reporting for itself (AC5): "bạn" instead of "Phụ huynh". */
  self: boolean;
  today: string;
  noteMax: number;
}) {
  const t = useTranslations("portalAbsence");
  const te = useTranslations("errors");
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState("");
  const [choice, setChoice] = useState<ReasonChoice | null>(null);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<PortalAbsencePreview | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [failed, setFailed] = useState<"failed" | "network" | "notFound" | null>(null);
  const [focusTarget, setFocusTarget] = useState(0);
  const resultRef = useRef<HTMLElement>(null);
  const [done, setDone] = useState<Recorded | null>(null);

  const reset = () => {
    setFromDate(today);
    setToDate("");
    setChoice(null);
    setNote("");
    setPreview(null);
    setRefusal(null);
    setError(null);
    setFailed(null);
    setDone(null);
  };

  const changeDates = (from: string, to: string) => {
    setFromDate(from);
    setToDate(to);
    setPreview(null);
    setRefusal(null);
    setError(null);
  };

  const fieldError = (name: string): string | null => {
    const code = error?.fields?.[name];
    if (!code) return null;
    if (name === "reasonChoice") return t("reasonRequired");
    return te(code as never);
  };
  const invalid = (name: string) => (fieldError(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});
  const errorLine = (name: string) => {
    const m = fieldError(name);
    return m ? (
      <p className="text-sm text-destructive" id={`${ids}-${name}-error`}>
        {m}
      </p>
    ) : null;
  };

  const onResult = <T,>(r: { ok: true; data: T } | { ok: false; error: AppError }, then: (data: T) => void) => {
    if (r.ok) {
      setError(null);
      setFailed(null);
      then(r.data);
      return;
    }
    // Field errors are shown only for fields the form has; anything else is the generic message.
    const shown = Object.keys(r.error.fields ?? {}).some((name) => SHOWN_FIELDS.includes(name));
    if (shown) {
      setError(r.error);
      setFailed(null);
    } else {
      setError(null);
      setFailed(r.error.code === "not_found" ? "notFound" : "failed");
    }
  };

  // After the preview loads, move focus to its heading (or the refusal) and scroll it into view.
  useEffect(() => {
    if (focusTarget === 0) return;
    const el = resultRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "center" });
  }, [focusTarget]);

  const runPreview = (from = fromDate, to = toDate) => {
    if (!choice) {
      setError({
        code: "validation.invalid",
        fields: { reasonChoice: "validation.required" },
      });
      return;
    }
    startTransition(async () => {
      setRefusal(null);
      try {
        const r = await previewPortalAbsenceAction({
          studentId,
          fromDate: from,
          toDate: to,
        });
        onResult(r, (p) => {
          setPreview(p);
          setRefusal(p.refusal);
          setFocusTarget((n) => n + 1);
        });
      } catch {
        setFailed("network");
      }
    });
  };

  // Today's class already ran: offer to start from tomorrow and check again.
  const tomorrow = addDay(today);
  const fromTomorrow = () => {
    const to = toDate && toDate >= tomorrow ? toDate : "";
    changeDates(tomorrow, to);
    runPreview(tomorrow, to);
  };

  const runSubmit = () =>
    startTransition(async () => {
      try {
        const r = await submitPortalAbsenceAction({
          studentId,
          fromDate,
          toDate,
          reasonChoice: choice ?? undefined,
          reasonNote: note,
        });
        onResult(r, (s) => {
          if (s.kind === "recorded") setDone(s);
          else setRefusal(s.refusal);
        });
      } catch {
        setFailed("network");
      }
    });

  if (done) return <Success done={done} childName={childName} self={self} onAnother={reset} />;

  const canSubmit = preview !== null && preview.refusal === null && refusal === null;

  return (
    <form
      className="flex flex-col gap-4"
      data-testid="absence-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) runSubmit();
        else runPreview();
      }}
    >
      <fieldset disabled={pending} className="contents">
        <Card>
          <CardContent className="flex flex-col gap-4 pt-4 md:pt-6">
            <Field id={`${ids}-fromDate`} label={t("fromDate")} required={t("required")} error={errorLine("fromDate")}>
              <Input
                id={`${ids}-fromDate`}
                name="fromDate"
                type="date"
                lang="vi"
                required
                min={today}
                value={fromDate}
                onChange={(e) => changeDates(e.target.value, toDate)}
                {...invalid("fromDate")}
              />
            </Field>
            <Field id={`${ids}-toDate`} label={t("toDate")} hint={t("toDateHint")} error={errorLine("toDate")}>
              <Input
                id={`${ids}-toDate`}
                name="toDate"
                type="date"
                lang="vi"
                min={fromDate || today}
                value={toDate}
                onChange={(e) => changeDates(fromDate, e.target.value)}
                {...invalid("toDate")}
              />
            </Field>
            <fieldset
              className="flex flex-col gap-2"
              {...(fieldError("reasonChoice") ? { "aria-describedby": `${ids}-reasonChoice-error` } : {})}
            >
              <legend className="mb-2 text-sm font-medium">
                {t("reason")} <span aria-hidden>*</span>
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {REASON_CHOICES.map((c) => (
                  <label
                    key={c}
                    className={cn(
                      "flex min-h-touch cursor-pointer items-center justify-center rounded-full border px-3 text-center text-sm font-medium",
                      "has-[:checked]:border-primary has-[:checked]:bg-primary has-[:checked]:text-primary-foreground",
                      "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2",
                    )}
                    data-testid="absence-reason"
                  >
                    <input
                      type="radio"
                      name="reasonChoice"
                      value={c}
                      className="sr-only"
                      checked={choice === c}
                      onChange={() => setChoice(c)}
                    />
                    {choice === c ? <CheckIcon className="mr-1.5 size-4 shrink-0" aria-hidden /> : null}
                    {t(`reasons.${c}`)}
                  </label>
                ))}
              </div>
              {errorLine("reasonChoice")}
            </fieldset>
            <Field
              id={`${ids}-reasonNote`}
              label={choice === "other" ? t("noteOther") : t("note")}
              required={choice === "other" ? t("required") : undefined}
              hint={choice === "other" ? t("noteOtherHint", { max: noteMax }) : t("noteHint", { max: noteMax })}
              error={errorLine("reasonNote")}
            >
              <textarea
                id={`${ids}-reasonNote`}
                name="reasonNote"
                rows={3}
                maxLength={noteMax}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-base placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:text-sm"
                {...invalid("reasonNote")}
              />
            </Field>
          </CardContent>
        </Card>
      </fieldset>

      {preview && !refusal ? (
        <PreviewList preview={preview} self={self} headingRef={resultRef} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("previewHint")}</p>
      )}

      {preview && refusal ? <PreviewList preview={preview} self={self} headingRef={null} /> : null}

      {refusal ? (
        <div
          ref={resultRef as RefObject<HTMLDivElement>}
          tabIndex={-1}
          role="alert"
          className="flex outline-none gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-3 text-sm"
          data-testid="absence-refusal"
        >
          <CircleAlertIcon className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
          <div className="flex flex-col gap-1">
            <p className="font-medium">{t("refusalTitle")}</p>
            <p>{t(`refusal.${refusal}`)}</p>
            {refusal === "session_started" && fromDate <= today ? (
              <Button type="button" variant="outline" className="mt-1 w-full sm:w-auto" disabled={pending} onClick={fromTomorrow}>
                {t("fromTomorrow")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {failed ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {t(failed)}
        </p>
      ) : null}

      {canSubmit ? (
        <Button type="submit" size="lg" className="w-full" disabled={pending} aria-busy={pending || undefined}>
          {pending ? t("submitting") : t("submit")}
        </Button>
      ) : (
        <Button
          type="submit"
          size="lg"
          variant={preview ? "outline" : "default"}
          className="w-full"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? t("previewing") : t("preview")}
        </Button>
      )}
    </form>
  );
}

function Field({
  id,
  label,
  required,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  /** Accessible text of the `*` mark; absent for optional fields. */
  required?: string;
  hint?: string;
  error: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required ? (
          <>
            {" "}
            <span aria-hidden>*</span>
            <span className="sr-only">{required}</span>
          </>
        ) : null}
      </Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      {error}
    </div>
  );
}

function addDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function PreviewList({
  preview,
  self,
  headingRef,
}: {
  preview: PortalAbsencePreview;
  self: boolean;
  headingRef: RefObject<HTMLElement | null> | null;
}) {
  const t = useTranslations("portalAbsence");
  const tw = useTranslations("timetable.weekday");
  return (
    <section className="flex flex-col gap-2" data-testid="absence-preview" aria-live="polite">
      <h2 ref={headingRef as RefObject<HTMLHeadingElement | null>} tabIndex={-1} className="text-base font-semibold outline-none">
        {t("sessionsTitle")}
      </h2>
      {preview.sessions.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground" data-testid="absence-no-sessions">
          {self ? t("noSessionsSelf") : t("noSessionsChild")}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("sessionsCount", { count: preview.sessions.length })}</p>
          <ul className="flex flex-col gap-2">
            {preview.sessions.map((s) => {
              const blocked = s.attendanceTaken ? "marked" : s.started ? "started" : null;
              return (
                <li
                  key={s.id}
                  className={cn("flex flex-col gap-1 rounded-md border px-3 py-2", blocked && "border-destructive/40 bg-destructive/5")}
                  data-testid="absence-session"
                  data-blocked={blocked ?? undefined}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {t("sessionDate", {
                        weekday: tw(String(s.weekday)),
                        date: formatDate(s.date),
                      })}
                    </span>
                    {blocked ? <Badge variant="destructive">{t(blocked)}</Badge> : null}
                  </div>
                  <span className="text-sm tabular-nums">{formatTimeRange(s.startTime, s.endTime)}</span>
                  <span className="text-sm break-words text-muted-foreground">{s.className}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function Success({ done, childName, self, onAnother }: { done: Recorded; childName: string; self: boolean; onAnother: () => void }) {
  const t = useTranslations("portalAbsence");
  // The form is replaced: move focus to the result so screen readers announce it.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const oneDay = done.fromDate === done.toDate;
  const from = formatDate(done.fromDate);
  const to = formatDate(done.toDate);
  const body = self
    ? oneDay
      ? t("successSelfDay", { date: from })
      : t("successSelf", { from, to })
    : oneDay
      ? t("successChildDay", { name: childName, date: from })
      : t("successChild", { name: childName, from, to });
  return (
    <Card data-testid="absence-success">
      <CardHeader>
        <CardTitle>
          <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold outline-none">
            <CircleCheckIcon className="size-5 text-success" aria-hidden />
            {t("successTitle")}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <p className="break-words">{body}</p>
        <p className="flex items-center gap-2">
          <CalendarCheckIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {t("successLessons", { count: done.lessonCount })}
        </p>
        <p>{self ? t("successMessageSelf") : t("successMessageChild")}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" size="lg" className="w-full sm:w-auto" onClick={onAnother}>
            {t("another")}
          </Button>
          <Button asChild size="lg" variant="outline" className="w-full sm:w-auto">
            <Link href="/portal">{t("backHome")}</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
