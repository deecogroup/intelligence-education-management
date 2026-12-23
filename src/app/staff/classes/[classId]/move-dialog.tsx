"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import type { MovePreview, MoveTarget } from "@/features/classes/move";
import { formatPattern } from "@/features/classes/pattern";
import { toLocal } from "@/features/classes/plan";
import type { RosterMember } from "@/features/classes/roster";
import { rosterLimit } from "@/features/classes/roster-rules";
import type { ClashOverrideReasonCode } from "@/features/clashes/types";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { ClashPanel } from "../clash-panel";
import { listMoveTargetsAction, moveStudentToClassAction, previewStudentMoveAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";

/** Reasons offered for going past the class maximum (codes of OVERRIDE_REASON_CODES). */
const CAPACITY_REASONS: OverrideReasonCode[] = ["family_request", "manager_decision", "other"];

type Targets = { targets: MoveTarget[]; defaultMovedOn: string };

// "Chuyển lớp" (issue #144): choose another class of the same course, the first day in it, then
// see what the move does before saving: the last day in the old class, the first new session,
// places, the student's clashes (#100), and the lessons skipped or repeated, which must be ticked.
export function MoveDialog({ classId, courseName, member, onDone }: { classId: string; courseName: string; member: RosterMember; onDone: () => void }) {
  const t = useTranslations("classes.roster");
  const tm = useTranslations("classes.roster.move");
  const tw = useTranslations("classes.weekdayShort");
  const te = useTranslations("errors");
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [loaded, setLoaded] = useState<{ data: Targets | null; error: AppError | null } | null>(null);
  const [toClassId, setToClassId] = useState("");
  const [movedOn, setMovedOn] = useState("");
  const [answer, setAnswer] = useState<{ key: string; preview: MovePreview | null; error: AppError | null } | null>(null);
  // Bumped after a refused save, so the preview is fetched again for the same class and date.
  const [round, setRound] = useState(0);
  const [capacityReason, setCapacityReason] = useState<OverrideReasonCode | "">("");
  const [clashReason, setClashReason] = useState<ClashOverrideReasonCode | "">("");
  const [gapConfirmed, setGapConfirmed] = useState(false);
  const [notifyFamily, setNotifyFamily] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  const errorMessage = (e: AppError) => {
    const values: Record<string, string | number> = { ...(e.meta ?? {}) };
    if (typeof values.date === "string") values.date = formatDate(values.date);
    return te(e.code as never, values as never);
  };

  // The targets, once.
  useEffect(() => {
    let live = true;
    (async () => {
      let result;
      try {
        result = await listMoveTargetsAction({ classId, classEnrolmentId: member.id });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (live) setLoaded(result.ok ? { data: result.data, error: null } : { data: null, error: result.error });
    })();
    return () => {
      live = false;
    };
  }, [classId, member.id]);

  const target = loaded?.data?.targets.find((x) => x.classId === toClassId) ?? null;
  const key = target && movedOn ? `${target.classId}|${movedOn}` : null;

  // The preview (read only), debounced, when a class and a date are chosen.
  useEffect(() => {
    if (key === null) return;
    let live = true;
    const timer = setTimeout(async () => {
      let next: { key: string; preview: MovePreview | null; error: AppError | null };
      try {
        const result = await previewStudentMoveAction({ classId, classEnrolmentId: member.id, toClassId, movedOn });
        next = result.ok ? { key, preview: result.data, error: null } : { key, preview: null, error: result.error };
      } catch {
        next = { key, preview: null, error: { code: "internal" } };
      }
      if (live) setAnswer(next);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, classId, member.id, toClassId, movedOn, round]);

  const current = answer && answer.key === key ? answer : null;
  const checking = key !== null && current === null;
  const preview = current?.preview ?? null;
  const gap = preview?.lessonGap ?? null;
  const hasGap = gap !== null && gap.offset !== null && gap.offset !== 0;
  const clashSummary = preview?.clashes;
  const clashBlocked = clashSummary ? clashSummary.blocked || (clashSummary.needsOverride && !clashSummary.canOverride) : false;
  const needsClashReason = !!clashSummary && !clashSummary.blocked && clashSummary.needsOverride && clashSummary.canOverride;
  const familyMessage = preview?.familyMessage ?? { enabled: false, consent: true };
  const capacity = preview?.capacity ?? null;
  const needsCapacityReason = capacity?.overMaximum === true;
  const limit = capacity ? rosterLimit(capacity.maxStudents, capacity.roomCapacity) : 0;

  function choose(next: MoveTarget) {
    setToClassId(next.classId);
    setMovedOn(next.defaultMovedOn);
    setGapConfirmed(false);
    setSubmitted(false);
    setError(null);
  }

  const missingReason = (needsCapacityReason && !capacityReason) || (needsClashReason && !clashReason);
  const missingTick = hasGap && !gapConfirmed;
  const canSubmit = !!preview && !pending && !checking && capacity?.blockedBy === null && !clashBlocked;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitted(true);
    if (!canSubmit || missingReason || missingTick) return;
    startTransition(async () => {
      let result;
      try {
        result = await moveStudentToClassAction({
          classId,
          classEnrolmentId: member.id,
          toClassId,
          movedOn,
          lessonGapConfirmed: gapConfirmed,
          reasonCode: needsCapacityReason && capacityReason ? capacityReason : null,
          clashOverride: needsClashReason && clashReason ? { reasonCode: clashReason } : null,
          notifyFamily: notifyFamily,
        });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        // The facts changed under the dialog (a place taken, an enrolment changed): look again.
        setAnswer(null);
        setRound((n) => n + 1);
        return;
      }
      const done = tm("done", { name: member.fullName, code: target?.code ?? "" });
      const outcome = result.data.message === "disabled" ? "" : tm(`result.${result.data.message}`);
      toast.success(outcome ? `${done} ${outcome}` : done);
      onDone();
    });
  }

  const dateError = error?.fields?.movedOn ?? current?.error?.fields?.movedOn;
  const dateProblem = error?.fields?.movedOn ? error : current?.error?.fields?.movedOn ? current.error : null;
  const otherError = current?.error && !current.error.fields?.movedOn ? current.error : null;
  const when = (iso: string) => {
    const l = toLocal(new Date(iso), preview?.timeZone ?? "Asia/Ho_Chi_Minh");
    return tm("when", { weekday: tw(String(l.weekday) as never), date: formatDate(l.date), time: l.time });
  };

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="move-dialog">
      <DialogHeader>
        <DialogTitle>{tm("title", { name: member.fullName })}</DialogTitle>
        <DialogDescription>{tm("description", { course: courseName })}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <fieldset className="flex flex-col gap-1" aria-busy={loaded === null}>
          <legend className="mb-1 text-sm font-medium">{tm("targets")}</legend>
          {loaded === null ? (
            <p className="text-sm text-muted-foreground">{tm("loading")}</p>
          ) : loaded.error ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(loaded.error)}
            </p>
          ) : loaded.data!.targets.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="move-no-targets">
              {tm("none", { course: courseName })}
            </p>
          ) : (
            <ul className="flex max-h-72 flex-col overflow-y-auto rounded-md border" data-testid="move-targets">
              {loaded.data!.targets.map((x) => {
                const targetLimit = rosterLimit(x.maxStudents, x.roomCapacity);
                // The chosen class shows the preview's own count once it is in (the date may have been changed).
                const count = preview && toClassId === x.classId && target?.classId === x.classId ? preview.capacity.count : x.count;
                const left = targetLimit - count;
                return (
                  <li key={x.classId} className="border-b last:border-b-0">
                    <label className="flex min-h-touch cursor-pointer items-start gap-3 px-3 py-2 text-sm md:min-h-10">
                      <input
                        type="radio"
                        name={`${ids}-target`}
                        className="mt-1 size-4 accent-primary"
                        checked={toClassId === x.classId}
                        onChange={() => choose(x)}
                        data-target-code={x.code}
                      />
                      <span className="flex flex-col gap-0.5">
                        <span className="font-medium">{tm("targetName", { code: x.code, name: x.name })}</span>
                        <span className="tabular-nums text-muted-foreground">{x.slots.length > 0 ? formatPattern(x.slots, (d) => tw(String(d) as never)) : tm("noSchedule")}</span>
                        <span className="text-muted-foreground">
                          {tm("teacherRoom", { teacher: x.teacherName ?? tm("noTeacher"), room: x.roomName ?? tm("noRoom") })}
                        </span>
                        <span className={`tabular-nums ${left > 0 ? "text-muted-foreground" : "font-medium text-foreground"}`}>
                          {left > 0 ? tm("placesLeft", { left, count, limit: targetLimit }) : tm("placesFull", { count, limit: targetLimit })}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>

        {target && (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-movedOn`}>{tm("movedOn")}</Label>
            <DateInput
              id={`${ids}-movedOn`}
              className="md:w-48"
              required
              min={target.movedOnMin}
              max={target.movedOnMax}
              value={movedOn}
              onValueChange={(v) => {
                setMovedOn(v);
                setGapConfirmed(false);
                setError(null);
              }}
              aria-invalid={dateError ? true : undefined}
              aria-describedby={`${ids}-movedOn-hint${dateError ? ` ${ids}-movedOn-error` : ""}`}
            />
            <p className="text-xs text-muted-foreground" id={`${ids}-movedOn-hint`}>
              {tm("movedOnHint")}
            </p>
            {dateProblem && (
              <p className="text-xs text-destructive" id={`${ids}-movedOn-error`}>
                {dateProblem.fields?.movedOn === "validation.invalid" ? tm("movedOnError") : errorMessage(dateProblem)}
              </p>
            )}
          </div>
        )}

        {target && movedOn && (
          <section aria-labelledby={`${ids}-preview`} aria-live="polite" className="flex flex-col gap-3 rounded-md border p-3" data-testid="move-preview">
            <h3 id={`${ids}-preview`} className="text-sm font-medium">
              {tm("previewTitle")}
            </h3>
            {checking && <p className="text-xs text-muted-foreground">{tm("checking")}</p>}
            {otherError && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(otherError)}
              </p>
            )}
            {preview && capacity && (
              <>
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div className="flex flex-col">
                    <dt className="text-xs text-muted-foreground">{tm("lastDay")}</dt>
                    <dd className="tabular-nums" data-testid="move-last-day">
                      {formatDate(preview.lastDayInOld)}
                    </dd>
                  </div>
                  <div className="flex flex-col">
                    <dt className="text-xs text-muted-foreground">{tm("firstSession")}</dt>
                    <dd className="tabular-nums" data-testid="move-first-session">
                      {preview.firstSession ? when(preview.firstSession.startsAt) : tm("noSession")}
                    </dd>
                  </div>
                </dl>
                <p className="text-sm tabular-nums" data-testid="move-capacity">
                  {tm("capacity", { count: capacity.count, limit })}
                </p>
                {capacity.blockedBy && (
                  <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="move-blocked">
                    {capacity.blockedBy === "room"
                      ? tm("roomBlocked", { room: capacity.roomCapacity ?? 0 })
                      : tm("classBlocked", { limit })}
                  </p>
                )}
                {needsCapacityReason && (
                  <div className="flex flex-col gap-2">
                    <p className="rounded-md border border-warning bg-warning/10 p-3 text-sm" role="status">
                      {capacity.roomCapacity !== null
                        ? t("addDialog.overMax", { adding: 1, max: capacity.maxStudents, room: capacity.roomCapacity })
                        : t("addDialog.overMaxNoRoom", { adding: 1, max: capacity.maxStudents })}
                    </p>
                    <Label htmlFor={`${ids}-reason`}>{t("addDialog.reason")}</Label>
                    <Select value={capacityReason} onValueChange={(v) => setCapacityReason(v as OverrideReasonCode)}>
                      <SelectTrigger id={`${ids}-reason`} className="md:w-72" aria-invalid={submitted && !capacityReason ? true : undefined}>
                        <SelectValue placeholder={t("addDialog.reasonPlaceholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        {CAPACITY_REASONS.map((r) => (
                          <SelectItem key={r} value={r}>
                            {t(`reason.${r}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {submitted && !capacityReason && <p className="text-xs text-destructive">{t("addDialog.reasonError")}</p>}
                  </div>
                )}
                {hasGap && gap && (
                  <div className="flex flex-col gap-2 rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="move-lesson-gap">
                    <p className="font-medium">{gap.offset! > 0 ? tm("skippedTitle", { count: gap.offset! }) : tm("repeatedTitle", { count: -gap.offset! })}</p>
                    <p>{tm("gapIntro")}</p>
                    <ul className="flex flex-col gap-1 pl-4">
                      {(gap.offset! > 0 ? gap.skipped : gap.repeated).map((l) => (
                        <li key={l.sequenceNo} className="list-disc">
                          {tm("lesson", { n: l.sequenceNo, title: l.title })}
                        </li>
                      ))}
                    </ul>
                    <label className="flex min-h-touch cursor-pointer items-start gap-3 md:min-h-0">
                      <input type="checkbox" className="mt-1 size-4 accent-primary" checked={gapConfirmed} onChange={(e) => setGapConfirmed(e.target.checked)} />
                      <span>{tm("confirmGap")}</span>
                    </label>
                    {submitted && !gapConfirmed && <p className="text-xs text-destructive">{tm("confirmGapError")}</p>}
                  </div>
                )}
                {gap && gap.offset === null && preview.firstSession && <p className="text-xs text-muted-foreground">{tm("gapUnknown")}</p>}
                {familyMessage.enabled && (
                  <div className="flex flex-col gap-1 text-sm" data-testid="move-notify">
                    <label className="flex min-h-touch cursor-pointer items-start gap-3 md:min-h-0">
                      <input
                        type="checkbox"
                        className="mt-1 size-4 accent-primary"
                        checked={notifyFamily && familyMessage.consent && !!preview.firstSession}
                        disabled={!familyMessage.consent || !preview.firstSession}
                        onChange={(e) => setNotifyFamily(e.target.checked)}
                        data-testid="move-notify-family"
                      />
                      <span>{tm("notifyFamily")}</span>
                    </label>
                    <p className="pl-7 text-xs text-muted-foreground">
                      {!familyMessage.consent ? tm("notifyFamilyNoConsent") : !preview.firstSession ? tm("notifyFamilyNoSession") : tm("notifyFamilyHint")}
                    </p>
                  </div>
                )}
                <ClashPanel
                  report={{ ...preview.clashes, sessionCount: preview.sessionCount, timeZone: preview.timeZone }}
                  checking={false}
                  reason={clashReason}
                  onReason={setClashReason}
                  reasonError={submitted && needsClashReason && !clashReason}
                />
              </>
            )}
          </section>
        )}

        {error && !error.fields?.movedOn && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="move-error">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {tm("cancel")}
          </Button>
          <Button type="submit" className="h-touch md:h-10" disabled={!canSubmit} data-testid="move-submit">
            {pending ? tm("saving") : tm("submit")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
