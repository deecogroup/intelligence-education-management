"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { nativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import type { RecordFromReviewResult, ReviewChild, ReviewItem, ReviewItemRef } from "@/features/absence-review/types";
import { REASON_CHOICES, REASON_NOTE_MAX } from "@/features/portal-absence/schema";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { dismissReviewItemAction, recordFromReviewAction } from "../../actions";

/** As REVIEW_NOTE_MAX (the server module pulls in schemas the browser does not need). */
const DISMISS_NOTE_MAX = 500;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export type FormSession = { studentId: string; sessionId: string; classId: string; className: string; day: string; time: string; marked: boolean };

// Record the absence, or dismiss the item. A failed save keeps what was typed; after a success the screen shows
// what happened (the item itself is closed).
export function ReviewForm({
  target,
  childOptions,
  defaults,
  several,
  today,
  earliest,
  sessions,
  canOpenSheet,
}: {
  target: { ref: ReviewItemRef; version: number | null; messageIds: string[] };
  childOptions: ReviewChild[];
  defaults: ReviewItem["extracted"];
  several: boolean;
  today: string;
  earliest: string;
  sessions: FormSession[];
  canOpenSheet: boolean;
}) {
  const t = useTranslations("absenceReview");
  const tr = useTranslations("portalAbsence.reasons");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [pending, start] = useTransition();
  const [studentId, setStudentId] = useState(defaults.studentId ?? (childOptions.length === 1 ? childOptions[0].studentId : ""));
  const [fromDate, setFromDate] = useState(defaults.fromDate ?? "");
  const [toDate, setToDate] = useState(defaults.toDate && defaults.toDate !== defaults.fromDate ? defaults.toDate : "");
  const [reason, setReason] = useState<string>(defaults.reason ?? "");
  const [note, setNote] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [done, setDone] = useState<(RecordFromReviewResult & { consent: boolean; marked: FormSession[] }) | null>(null);
  const [dismissOpen, setDismissOpen] = useState(false);
  const [dismissNote, setDismissNote] = useState("");
  const [dismissError, setDismissError] = useState<AppError | null>(null);

  const child = childOptions.find((c) => c.studentId === studentId);
  const until = toDate || fromDate;
  const picked = child && ISO.test(fromDate) && ISO.test(until);
  const covered = picked ? sessions.filter((s) => s.studentId === studentId && s.day >= fromDate && s.day <= until) : [];
  const text = (e: AppError) => (e.code === "conflict.stale" ? t("stale") : te(e.code as never, (e.meta ?? {}) as never));
  const fieldError = (name: string) => {
    const code = error?.fields?.[name];
    return code ? (
      <p role="alert" className="text-sm text-destructive">
        {te(code as never)}
      </p>
    ) : null;
  };
  const invalid = (name: string) => (error?.fields?.[name] ? { "aria-invalid": true as const } : {});

  function submit(e: FormEvent) {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await recordFromReviewAction({ ...target, studentId: studentId || undefined, fromDate, toDate, reason: reason || undefined, note });
      if (!r.ok) return setError(r.error);
      setDone({ ...r.data, consent: !!child?.messagesConsent, marked: covered.filter((s) => s.marked) });
    });
  }

  function dismiss() {
    start(async () => {
      setDismissError(null);
      const r = await dismissReviewItemAction({ ...target, note: dismissNote });
      if (!r.ok) return setDismissError(r.error);
      toast.success(t("dismiss.done"));
      router.push("/staff/absences/review");
    });
  }

  // One absence is recorded here; the others, maybe of a sibling, are entered on the child's absence page.
  const severalHint = several && childOptions.length > 0 && (
    <div className="rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="review-several">
      <p>{t("form.several")}</p>
      <div className="flex flex-col items-start">
        {childOptions.map((c) => (
          <Link key={c.studentId} href={`/staff/students/${c.studentId}/absences`} className="inline-flex min-h-touch items-center font-medium underline underline-offset-4 md:min-h-0">
            {t("form.absencePage", { name: c.fullName })}
          </Link>
        ))}
      </div>
    </div>
  );

  const reload = (
    <Button type="button" variant="outline" className="h-touch self-start md:h-10" onClick={() => window.location.reload()}>
      {t("reload")}
    </Button>
  );

  if (done) {
    return (
      <Card data-testid="review-done">
        <CardContent className="flex flex-col gap-2 pt-4 text-sm md:pt-6" role="status">
          <p className="font-medium">{done.alreadyRecorded ? t("done.already") : t("done.recorded", { count: done.lessonCount })}</p>
          <p>
            {!done.consent
              ? t("done.noConfirmation")
              : done.confirmation === "off"
                ? t("done.confirmationOff")
                : done.confirmation === "already_filed"
                  ? t("done.confirmationBefore")
                  : t("done.confirmation")}
          </p>
          {done.markedCount > 0 && <p>{t("done.marked", { count: done.markedCount })}</p>}
          {canOpenSheet &&
            done.marked.map((s) => (
              <Link key={s.sessionId} href={`/staff/classes/${s.classId}/sessions/${s.sessionId}`} className="inline-flex min-h-touch items-center underline underline-offset-4 md:min-h-0">
                {t("done.openSheet", { name: s.className, date: formatDate(s.day) })}
              </Link>
            ))}
          {severalHint}
          <Button asChild variant="outline" className="h-touch self-start md:h-10">
            <Link href="/staff/absences/review">{t("detail.back")}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("form.title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {severalHint}
          {childOptions.length === 0 ? (
            <p className="text-sm">{t("form.noChildren")}</p>
          ) : (
            <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2" data-testid="review-form">
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor={`${ids}-student`}>{t("form.student")}</Label>
                <select id={`${ids}-student`} className={nativeSelect} value={studentId} onChange={(e) => setStudentId(e.target.value)} {...invalid("studentId")}>
                  <option value="">{t("form.choose")}</option>
                  {childOptions.map((c) => (
                    <option key={c.studentId} value={c.studentId}>
                      {c.fullName}
                    </option>
                  ))}
                </select>
                {fieldError("studentId")}
                {child && !child.messagesConsent && (
                  <p className="text-sm font-medium" data-testid="review-no-consent">
                    {t("form.noConsent")}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-from`}>{t("form.fromDate")}</Label>
                <DateInput id={`${ids}-from`} value={fromDate} onValueChange={setFromDate} min={earliest} {...invalid("fromDate")} />
                {fieldError("fromDate")}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-to`}>{t("form.toDate")}</Label>
                <DateInput id={`${ids}-to`} value={toDate} onValueChange={setToDate} min={fromDate || earliest} {...invalid("toDate")} />
                {fieldError("toDate")}
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor={`${ids}-reason`}>{t("form.reason")}</Label>
                <select id={`${ids}-reason`} className={nativeSelect} value={reason} onChange={(e) => setReason(e.target.value)} {...invalid("reason")}>
                  <option value="">{t("form.chooseReason")}</option>
                  {REASON_CHOICES.map((c) => (
                    <option key={c} value={c}>
                      {tr(c)}
                    </option>
                  ))}
                </select>
                {fieldError("reason")}
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor={`${ids}-note`}>{reason === "other" ? t("form.noteOther") : t("form.note")}</Label>
                <Textarea id={`${ids}-note`} value={note} maxLength={REASON_NOTE_MAX} onChange={(e) => setNote(e.target.value)} aria-describedby={`${ids}-hint`} {...invalid("note")} />
                <p id={`${ids}-hint`} className="text-xs text-muted-foreground">
                  {t("form.noteHint")}
                </p>
                {fieldError("note")}
              </div>
              <div className="flex flex-col gap-2 text-sm sm:col-span-2" data-testid="review-sessions">
                <p className="font-medium">{t("form.sessions")}</p>
                {!picked ? (
                  <p className="text-muted-foreground">{t("form.pickDates")}</p>
                ) : covered.length === 0 ? (
                  <p className="text-muted-foreground">{t("form.noSessions")}</p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {covered.map((s) => (
                      <li key={s.sessionId} className="flex flex-wrap items-center gap-2 tabular-nums">
                        <span className="break-words">
                          {s.time} · {s.className}
                        </span>
                        {s.marked && <Badge variant="secondary">{t("form.marked")}</Badge>}
                        {s.marked && canOpenSheet && s.day <= today && (
                          <Link href={`/staff/classes/${s.classId}/sessions/${s.sessionId}`} className="underline underline-offset-4">
                            {t("done.openSheet", { name: s.className, date: formatDate(s.day) })}
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {covered.some((s) => s.marked) && <p data-testid="review-marked">{t("form.markedWarning")}</p>}
              </div>
              {error && !error.fields && (
                <div role="alert" className="flex flex-col gap-2 text-sm text-destructive sm:col-span-2">
                  <p>{text(error)}</p>
                  {error.code === "conflict.stale" && reload}
                </div>
              )}
              <div className="sm:col-span-2">
                <Button type="submit" className="h-touch w-full md:h-10 md:w-auto" disabled={pending} aria-busy={pending || undefined}>
                  {pending ? t("form.saving") : t("form.submit")}
                </Button>
              </div>
            </form>
          )}
          <Button type="button" variant="outline" className="h-touch w-full md:h-10 md:w-auto md:self-start" disabled={pending} onClick={() => setDismissOpen(true)} data-testid="review-dismiss">
            {t("dismiss.button")}
          </Button>
        </CardContent>
      </Card>

      <Dialog open={dismissOpen} onOpenChange={(o) => !pending && setDismissOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("dismiss.title")}</DialogTitle>
            <DialogDescription>{target.ref.kind === "conversation" ? t("dismiss.conversation") : t("dismiss.messages")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-dismiss`}>{target.ref.kind === "conversation" ? t("dismiss.note") : t("dismiss.noteOptional")}</Label>
            <Textarea id={`${ids}-dismiss`} value={dismissNote} maxLength={DISMISS_NOTE_MAX} onChange={(e) => setDismissNote(e.target.value)} />
            {dismissError?.fields?.note && (
              <p role="alert" className="text-sm text-destructive">
                {te(dismissError.fields.note as never)}
              </p>
            )}
          </div>
          {dismissError && !dismissError.fields && (
            <div role="alert" className="flex flex-col gap-2 text-sm text-destructive">
              <p>{text(dismissError)}</p>
              {dismissError.code === "conflict.stale" && reload}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setDismissOpen(false)} disabled={pending}>
              {t("dismiss.cancel")}
            </Button>
            <Button type="button" className="h-touch md:h-10" onClick={dismiss} disabled={pending} data-testid="review-dismiss-confirm">
              {t("dismiss.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
