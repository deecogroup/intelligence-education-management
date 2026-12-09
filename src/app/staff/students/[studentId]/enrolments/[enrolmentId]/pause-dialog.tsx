"use client";

import { CheckCircle2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseDisplayDate, toDisplayDate } from "@/features/payment-schedules/form";
import { PAUSE_REASON_MAX, parsePauseDraft, pauseEffect, type PauseDraft, type PauseField, type PauseFieldErrors } from "@/features/pauses/form";
import type { PauseDone } from "@/features/pauses/service";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { pauseLengthDays } from "@/modules/records/pause-model";
import { pauseEnrolmentAction, refreshStudentPagesAction } from "../../../actions";
import { messageValues } from "../../../payment-fields";

// Pause an enrolment (issue #123 AC1, AC2, AC4): from, to and a reason. The dialog shows what the
// pause does to the course (sessions left kept as they are, or the new planned end of a month
// course) and when the owner is needed (longer than the limit for a branch manager). The server
// checks it all again; the database has the last word. Desktop-first, one column at 375 px.

type Props = {
  enrolmentId: string;
  courseName: string;
  today: string;
  isOwner: boolean;
  maxDays: number;
  billingUnit: "sessions" | "months";
  extendMonthCourses: boolean;
  plannedEnd: string | null;
  sessionsLeft: number | null;
};

export function PauseDialog(p: Props) {
  const t = useTranslations("pauses");
  const tf = useTranslations("pauses.form");
  const te = useTranslations("errors");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const blank = (): PauseDraft => ({ startsOn: toDisplayDate(p.today), endsOn: "", reason: "" });
  const [draft, setDraft] = useState<PauseDraft>(blank);
  const [fields, setFields] = useState<PauseFieldErrors>({});
  const [formError, setFormError] = useState<AppError | null>(null);
  const [done, setDone] = useState<PauseDone | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setDraft(blank());
      setFields({});
      setFormError(null);
      setDone(null);
    } else if (done) {
      startTransition(async () => {
        await refreshStudentPagesAction();
      });
    }
    setOpen(next);
  }

  function update(patch: Partial<PauseDraft>) {
    setDraft((d) => ({ ...d, ...patch }));
    setFields((f) => {
      const next = { ...f };
      for (const k of Object.keys(patch) as PauseField[]) delete next[k];
      if (patch.startsOn !== undefined) delete next.endsOn;
      return next;
    });
    setFormError(null);
  }

  function save() {
    if (inFlight.current) return;
    const parsed = parsePauseDraft(draft, { maxDays: p.maxDays, isOwner: p.isOwner });
    if (!parsed.ok) {
      setFields(parsed.fields);
      return;
    }
    inFlight.current = true;
    setFields({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<PauseDone>;
      try {
        result = await pauseEnrolmentAction({ enrolmentId: p.enrolmentId, startsOn: parsed.startsOn, endsOn: parsed.endsOn, reason: parsed.reason });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setDone(result.data);
        return;
      }
      const error = result.error;
      if (error.fields && Object.keys(error.fields).length > 0) {
        const next: PauseFieldErrors = {};
        for (const [k, code] of Object.entries(error.fields)) if (k === "startsOn" || k === "endsOn" || k === "reason") next[k] = { code };
        if (Object.keys(next).length > 0) {
          setFields(next);
          return;
        }
      }
      setFormError(error);
    });
  }

  const fieldId = (f: PauseField) => `${ids}-${f}`;
  const invalid = (f: PauseField) => (fields[f] ? { "aria-invalid": true as const, "aria-describedby": `${fieldId(f)}-error` } : {});
  const fieldError = (f: PauseField) =>
    fields[f] ? (
      <p className="text-sm text-destructive" id={`${fieldId(f)}-error`}>
        {te(fields[f]!.code as never, messageValues(fields[f]!.meta) as never)}
      </p>
    ) : null;

  // The preview of what the pause does (AC2) and whether the owner is needed (AC4).
  const startsOn = parseDisplayDate(draft.startsOn);
  const endsOn = parseDisplayDate(draft.endsOn);
  const days = startsOn !== null && endsOn !== null && endsOn >= startsOn ? pauseLengthDays(startsOn, endsOn) : null;
  const effect = days === null ? null : pauseEffect({ billingUnit: p.billingUnit, extendMonthCourses: p.extendMonthCourses, plannedEnd: p.plannedEnd, days, sessionsLeft: p.sessionsLeft });
  const ownerNeeded = days !== null && days > p.maxDays;

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" className="h-touch md:h-10" onClick={() => openChange(true)} data-testid="pause-open">
        {t("pauseButton")}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="pause-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{tf("title")}</DialogTitle>
          <DialogDescription>{p.courseName}</DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col gap-3" role="status" data-testid="pause-done">
            <p className="flex items-start gap-2 font-medium">
              <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
              <span>{tf("done", { count: done.days })}</span>
            </p>
            {done.sessionsFrozen !== null ? <p className="text-sm">{tf("doneFrozen", { count: done.sessionsFrozen })}</p> : null}
            <DialogFooter>
              <Button type="button" className="h-touch md:h-10" onClick={() => openChange(false)} data-testid="pause-done-close">
                {tf("close")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="flex min-w-0 flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <p className="text-sm text-muted-foreground">{tf("intro", { maxDays: p.maxDays })}</p>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={fieldId("startsOn")}>{tf("startsOn")}</Label>
                <Input id={fieldId("startsOn")} inputMode="numeric" autoComplete="off" placeholder={tf("datePlaceholder")} value={draft.startsOn} onChange={(e) => update({ startsOn: e.target.value })} data-testid="pause-from" {...invalid("startsOn")} />
                {fieldError("startsOn")}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={fieldId("endsOn")}>{tf("endsOn")}</Label>
                <Input id={fieldId("endsOn")} inputMode="numeric" autoComplete="off" placeholder={tf("datePlaceholder")} value={draft.endsOn} onChange={(e) => update({ endsOn: e.target.value })} data-testid="pause-to" {...invalid("endsOn")} />
                {fieldError("endsOn")}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("reason")}>{tf("reason")}</Label>
              <Textarea id={fieldId("reason")} rows={3} maxLength={PAUSE_REASON_MAX} value={draft.reason} onChange={(e) => update({ reason: e.target.value })} data-testid="pause-reason" {...invalid("reason")} />
              {fieldError("reason") ?? <p className="text-xs text-muted-foreground">{tf("reasonHint")}</p>}
            </div>

            <div className="min-w-0 rounded-md border bg-muted/40 p-3 text-sm break-words" data-testid="pause-effect" aria-live="polite">
              <p className="font-medium">{tf("effectTitle")}</p>
              {days !== null ? <p className="tabular-nums">{tf("length", { count: days })}</p> : null}
              {effect === null ? (
                <p className="text-muted-foreground">{tf("effectPending")}</p>
              ) : effect.kind === "sessions" ? (
                <p className="tabular-nums" data-testid="pause-effect-sessions">
                  {effect.left !== null ? tf("effectSessions", { left: effect.left }) : tf("effectSessionsPlain")}
                </p>
              ) : effect.kind === "months_moved" ? (
                <p className="tabular-nums" data-testid="pause-effect-moved">
                  {tf("effectMoved", { from: formatDate(effect.from), to: formatDate(effect.to), count: effect.days })}
                </p>
              ) : effect.kind === "months_fixed" ? (
                <p className="tabular-nums" data-testid="pause-effect-fixed">
                  {tf("effectFixed", { end: formatDate(effect.end) })}
                </p>
              ) : (
                <p>{tf("effectUnknown")}</p>
              )}
              <p className="mt-1 text-muted-foreground">{tf("effectRoster")}</p>
            </div>

            {ownerNeeded ? (
              <p className="text-sm text-warning-foreground rounded-md bg-warning p-3" role="status" data-testid="pause-owner-needed">
                {p.isOwner ? tf("ownerNeededYou", { maxDays: p.maxDays }) : tf("ownerNeeded", { maxDays: p.maxDays })}
              </p>
            ) : null}

            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="pause-error">
                {te(formError.code as never, messageValues(formError.meta) as never)}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {tf("cancel")}
              </Button>
              <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="pause-save">
                {pending ? tf("saving") : tf("submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
