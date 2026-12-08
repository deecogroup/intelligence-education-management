"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseDisplayDate, toDisplayDate } from "@/features/payment-schedules/form";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { addDays, pauseLengthDays } from "@/modules/records/pause-model";
import { cancelPauseAction, changePauseEndAction, endPauseTodayAction } from "../../../actions";
import { messageValues } from "../../../payment-fields";

// Change the end of a pause, end it today, or cancel it (issue #123). A branch manager may always
// shorten or cancel; making a pause longer than the limit is the owner's (the server says so).
// Each action carries the pause's version: a pause changed meanwhile asks for a reload.

type Done = { pauseId: string; version: number; cancelled: boolean };
type Kind = "changeEnd" | "endToday" | "cancel";

export function PauseActions({
  pauseId,
  version,
  startsOn,
  endsOn,
  phase,
  isOwner,
  maxDays,
  today,
}: {
  pauseId: string;
  version: number;
  startsOn: string;
  endsOn: string;
  phase: "upcoming" | "current";
  isOwner: boolean;
  maxDays: number;
  /** The center local date: the new end may not be before yesterday. */
  today: string;
}) {
  const t = useTranslations("pauses.actions");
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap" data-testid="pause-actions">
      <PauseAction kind="changeEnd" label={t("changeEnd")} {...{ pauseId, version, startsOn, endsOn, isOwner, maxDays, today }} />
      {phase === "current" ? <PauseAction kind="endToday" label={t("endToday")} {...{ pauseId, version, startsOn, endsOn, isOwner, maxDays, today }} /> : null}
      <PauseAction kind="cancel" label={t("cancel")} {...{ pauseId, version, startsOn, endsOn, isOwner, maxDays, today }} />
    </div>
  );
}

function PauseAction({
  kind,
  label,
  pauseId,
  version,
  startsOn,
  endsOn,
  isOwner,
  maxDays,
  today,
}: {
  kind: Kind;
  label: string;
  pauseId: string;
  version: number;
  startsOn: string;
  endsOn: string;
  isOwner: boolean;
  maxDays: number;
  /** The center local date: the new end may not be before yesterday. */
  today: string;
}) {
  const t = useTranslations("pauses.actions");
  const te = useTranslations("errors");
  const id = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [end, setEnd] = useState(toDisplayDate(endsOn));
  const [error, setError] = useState<AppError | null>(null);
  const [endError, setEndError] = useState<string | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setEnd(toDisplayDate(endsOn));
      setError(null);
      setEndError(null);
    }
    setOpen(next);
  }

  function run() {
    if (inFlight.current) return;
    let call: () => Promise<Result<Done>>;
    if (kind === "changeEnd") {
      const d = parseDisplayDate(end);
      if (d === null) return setEndError("pause.invalid_date");
      if (d < startsOn) return setEndError("pause.end_before_start");
      if (d === endsOn) return setEndError("pause.nothing_to_change");
      if (d < addDays(today, -1)) return setEndError("pause.past_end");
      if (!isOwner && d > endsOn && pauseLengthDays(startsOn, d) > maxDays) return setEndError("pause.owner_required");
      call = () => changePauseEndAction({ pauseId, endsOn: d, version });
    } else if (kind === "endToday") {
      call = () => endPauseTodayAction({ pauseId, version });
    } else {
      call = () => cancelPauseAction({ pauseId, version });
    }
    inFlight.current = true;
    setError(null);
    setEndError(null);
    startTransition(async () => {
      let result: Result<Done>;
      try {
        result = await call();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setOpen(false);
        router.refresh();
        return;
      }
      const code = result.error.fields?.endsOn;
      if (code && kind === "changeEnd") {
        setEndError(code);
        return;
      }
      setError(result.error);
    });
  }

  const errorText = (code: string, meta?: Record<string, string | number>) => te(code as never, messageValues(meta) as never);
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" onClick={() => openChange(true)} data-testid={`pause-${kind}`}>
        {label}
      </Button>
      <DialogContent className="sm:max-w-md" data-testid={`pause-${kind}-dialog`} onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="tabular-nums">{t("current", { from: formatDate(startsOn), to: formatDate(endsOn) })}</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          {kind === "changeEnd" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-end`}>{t("newEnd")}</Label>
              <Input
                id={`${id}-end`}
                inputMode="numeric"
                autoComplete="off"
                placeholder={t("datePlaceholder")}
                value={end}
                onChange={(e) => {
                  setEnd(e.target.value);
                  setEndError(null);
                }}
                data-testid="pause-new-end"
                {...(endError ? { "aria-invalid": true as const, "aria-describedby": `${id}-end-error` } : {})}
              />
              <p className="text-xs text-muted-foreground">{t("newEndHint", { maxDays })}</p>
              {endError ? (
                <p className="text-sm text-destructive" id={`${id}-end-error`}>
                  {errorText(endError, { maxDays })}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-sm">{kind === "endToday" ? t("endTodayConfirm") : t("cancelConfirm")}</p>
          )}
          {error ? (
            <p className="text-sm text-destructive" role="alert" data-testid="pause-action-error">
              {errorText(error.code, error.meta)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
              {t("back")}
            </Button>
            <Button type="submit" variant={kind === "changeEnd" ? "default" : "destructive"} className="h-touch md:h-10" disabled={pending} data-testid={`pause-${kind}-confirm`}>
              {pending ? t("saving") : kind === "changeEnd" ? t("save") : label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
