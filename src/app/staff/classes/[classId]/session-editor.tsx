"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { localToUtc, toLocal } from "@/features/classes/plan";
import type { ClassSessionView } from "@/features/classes/service";
import { summarize } from "@/features/clashes/rules";
import type { ClassClashesDetails, ClashOverrideReasonCode } from "@/features/clashes/types";
import { MANUAL_SCHEDULE_CHANGE_REASON_CODES, type ScheduleChangeReasonCode } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { ClashPanel, type ClashPanelReport } from "../clash-panel";
import { SessionGuestsResult, SessionGuestsWarning, releasedCount } from "../session-guests-panel";
import type { SessionGuest } from "@/features/classes/session-guests-types";
import { addSessionAction, cancelSessionAction, moveSessionAction, previewSessionChangeAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";
import { TimeInput } from "@/components/ui/time-input";

export type SessionEditorTarget = { kind: "move" | "cancel"; session: ClassSessionView } | { kind: "add" };
export type SessionEditorOptions = {
  teachers: { id: string; fullName: string }[];
  rooms: { id: string; name: string }[];
  /** The class's teacher and room: the defaults of an added session. */
  classTeacherId: string | null;
  classRoomId: string | null;
};

const NONE = "none";
/** Fields the form shows an error under; any other refusal is shown above the buttons. */
const SHOWN_FIELDS = new Set(["roomId", "teacherId", "startsAt", "endsAt", "addReplacement"]);
const MAX_DAY_MS = 24 * 60 * 60_000;

/**
 * The session editor (issue #101): move a session (date, time, room, teacher), cancel it with a
 * reason (a replacement at the end of the schedule is ticked by default), or add a one-off
 * session. The clash panel of #100 shows what saving would find while the user edits.
 */
export function SessionEditor({
  classId,
  target,
  options,
  timeZone,
  onClose,
}: {
  classId: string;
  target: SessionEditorTarget | null;
  options: SessionEditorOptions;
  timeZone: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      {target && <EditorForm key={target.kind === "add" ? "add" : `${target.kind}-${target.session.id}`} classId={classId} target={target} options={options} timeZone={timeZone} onClose={onClose} />}
    </Dialog>
  );
}

function EditorForm({
  classId,
  target,
  options,
  timeZone,
  onClose,
}: {
  classId: string;
  target: SessionEditorTarget;
  options: SessionEditorOptions;
  timeZone: string;
  onClose: () => void;
}) {
  const t = useTranslations("classes.sessionEditor");
  const te = useTranslations("errors");
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const kind = target.kind;
  const session = target.kind === "add" ? null : target.session;

  const [date, setDate] = useState(session?.date ?? "");
  const [startTime, setStartTime] = useState(session?.startTime ?? "");
  const [endTime, setEndTime] = useState(session?.endTime ?? "");
  const [roomId, setRoomId] = useState(session ? (session.roomId ?? NONE) : (options.classRoomId ?? NONE));
  const [teacherId, setTeacherId] = useState(session ? (session.teacherId ?? NONE) : (options.classTeacherId ?? NONE));
  const [reason, setReason] = useState<ScheduleChangeReasonCode | "">("");
  const [reasonError, setReasonError] = useState(false);
  const [note, setNote] = useState("");
  const [addReplacement, setAddReplacement] = useState(true);
  const [overrideReason, setOverrideReason] = useState<ClashOverrideReasonCode | "">("");
  const [overrideError, setOverrideError] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [openedAt] = useState(() => Date.now());

  // The new times as UTC instants, or null while the fields are incomplete or inconsistent.
  const instants = (() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) return null;
    const startsAt = localToUtc(date, startTime, timeZone);
    const endsAt = localToUtc(date, endTime, timeZone);
    return { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), span: endsAt.getTime() - startsAt.getTime() };
  })();
  const timesInvalid = kind !== "cancel" && instants !== null && (instants.span <= 0 || instants.span > MAX_DAY_MS);
  const ref = (v: string) => (v === NONE ? null : v);
  // What the clash check needs (no reason or note), and what the save adds to it.
  const times = instants ? { startsAt: instants.startsAt, endsAt: instants.endsAt } : {};
  const questionFields =
    kind === "cancel"
      ? { id: session!.id, version: session!.version, addReplacement }
      : kind === "move"
        ? { id: session!.id, version: session!.version, ...times, roomId: ref(roomId), teacherId: ref(teacherId) }
        : { classId, ...times, roomId: ref(roomId), teacherId: ref(teacherId) };
  const changeFields = { ...questionFields, reasonCode: reason || null, reasonNote: note };

  // The clash check while the user edits (debounced). The answer is kept with the question it
  // answers, so an answer to an older question is never shown as current.
  const ready = kind === "cancel" || (instants !== null && !timesInvalid);
  const questionKey = !ready
    ? null
    : JSON.stringify([kind, session?.id, instants?.startsAt, instants?.endsAt, roomId, teacherId, kind === "cancel" ? addReplacement : null]);
  const [answer, setAnswer] = useState<{ key: string; report: ClashPanelReport | null; replacement: { startsAt: string; endsAt: string } | null; guests: SessionGuest[]; refused?: boolean } | null>(null);
  // After a save that undid bookings: the dialog stays open and lists who to contact.
  const [retryTick, setRetryTick] = useState(0);
  const [done, setDone] = useState<{ title: string; guests: SessionGuest[] } | null>(null);
  useEffect(() => {
    if (questionKey === null) return;
    let current = true;
    const timer = setTimeout(async () => {
      let report: ClashPanelReport | null = null;
      let replacement: { startsAt: string; endsAt: string } | null = null;
      let guests: SessionGuest[] = [];
      let refused = false;
      try {
        const result = await previewSessionChangeAction({ action: kind, ...questionFields });
        if (result.ok) {
          report = result.data;
          replacement = result.data.replacement;
          guests = result.data.guests;
        } else if (result.error.code !== "internal") refused = true;
      } catch {
        report = null;
      }
      if (current) setAnswer({ key: questionKey, report, replacement, guests, refused });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The question key stands for every input of the question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionKey, retryTick]);
  const checking = questionKey !== null && answer?.key !== questionKey;
  const current = questionKey !== null && answer?.key === questionKey ? answer : null;
  const clashReport = current?.report ?? null;
  // No answer at all (thrown or internal): who is affected is unknown, so move/cancel waits for a retry.
  // A refusal of the question itself is left to the save, which shows the server's message.
  const previewFailed = kind !== "add" && !checking && current !== null && current.report === null && !current.refused;
  const summary = clashReport ? summarize(clashReport.clashes, clashReport.canOverride) : null;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (kind === "cancel" && !reason) {
      setReasonError(true);
      return;
    }
    if (!ready) return;
    const needsOverride = !!summary?.needsOverride && !summary.blocked && summary.canOverride;
    if (needsOverride && !overrideReason) {
      setOverrideError(true);
      return;
    }
    setOverrideError(false);
    setReasonError(false);
    setError(null);
    const clashOverride = needsOverride && overrideReason ? { reasonCode: overrideReason } : undefined;
    startTransition(async () => {
      let result: Result<{ replacement?: { sequenceNo: number } | null; sequenceNo: number; guests?: SessionGuest[] }>;
      try {
        result =
          kind === "move"
            ? await moveSessionAction({ ...changeFields, clashOverride })
            : kind === "cancel"
              ? await cancelSessionAction({ ...changeFields, clashOverride })
              : await addSessionAction({ ...changeFields, clashOverride });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        const details = result.error.code === "classes.clashes" ? (result.error.details as ClassClashesDetails | undefined) : undefined;
        if (details && questionKey !== null) {
          setAnswer({
            key: questionKey,
            report: { clashes: details.clashes, canOverride: details.canOverride, timeZone: details.timeZone ?? timeZone, travelBufferMinutes: clashReport?.travelBufferMinutes },
            replacement: current?.replacement ?? null,
            guests: current?.guests ?? [],
          });
        }
        return setError(result.error);
      }
      const message =
        kind === "move"
          ? t("movedDone")
          : kind === "add"
            ? t("addedDone", { n: result.data.sequenceNo })
            : result.data.replacement
              ? t("cancelledReplacement", { n: result.data.replacement.sequenceNo })
              : t("cancelledDone");
      const guests = result.data.guests ?? [];
      if (guests.length > 0 && kind !== "add") {
        // Staff must call these families: keep the dialog open with the list.
        const n = session!.sequenceNo;
        const title =
          kind === "move"
            ? t("resultMovedTitle", { n, when: `${formatDate(date)}, ${formatTimeRange(startTime, endTime)}` })
            : result.data.replacement
              ? t("resultCancelledReplacement", { n, m: result.data.replacement.sequenceNo })
              : t("resultCancelledTitle", { n });
        toast.success(message);
        setDone({ title, guests });
        return;
      }
      toast.success(message);
      onClose();
    });
  }

  const replacementWhen = current?.replacement
    ? `${formatDate(toLocal(new Date(current.replacement.startsAt), timeZone).date)}, ${formatTimeRange(toLocal(new Date(current.replacement.startsAt), timeZone).time, toLocal(new Date(current.replacement.endsAt), timeZone).time)}`
    : null;
  const fieldError = (name: string) => error?.fields?.[name];
  const pastNote = kind !== "cancel" && instants !== null && new Date(instants.startsAt).getTime() <= openedAt;
  const title = kind === "add" ? t("addTitle") : kind === "move" ? t("moveTitle", { n: session!.sequenceNo }) : t("cancelTitle", { n: session!.sequenceNo });
  const description = kind === "add" ? t("addDescription") : kind === "move" ? t("moveDescription") : t("cancelDescription");
  const guests = current?.guests ?? [];
  const undone = releasedCount(guests);
  const submitLabel =
    kind === "add"
      ? t("submitAdd")
      : kind === "move"
        ? undone > 0
          ? t("submitMoveCost", { count: undone })
          : t("submitMove")
        : undone > 0
          ? t("submitCancelCost", { count: undone })
          : t("submitCancel");
  const blocked = !!summary?.blocked || (!!summary?.needsOverride && !summary.canOverride);

  const choose = (name: string, label: string, value: string, onChange: (v: string) => void, items: { id: string; label: string }[], none: string) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={`${ids}-${name}`} aria-invalid={fieldError(name) ? true : undefined}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{none}</SelectItem>
          {items.map((i) => (
            <SelectItem key={i.id} value={i.id}>
              {i.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {fieldError(name) && <p className="text-xs text-destructive">{te(fieldError(name) as never)}</p>}
    </div>
  );
  // A teacher or room the session already has stays selectable when it is no longer offered.
  const teachers = [...options.teachers];
  if (session?.teacherId && session.teacherName && !teachers.some((x) => x.id === session.teacherId)) teachers.unshift({ id: session.teacherId, fullName: session.teacherName });
  const rooms = [...options.rooms];
  if (session?.roomId && session.roomName && !rooms.some((x) => x.id === session.roomId)) rooms.unshift({ id: session.roomId, name: session.roomName });
  const reasonSelect = (required: boolean) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${ids}-reason`}>{required ? t("reason") : t("reasonOptional")}</Label>
      <Select value={reason || (required ? "" : NONE)} onValueChange={(v) => { setReason(v === NONE ? "" : (v as ScheduleChangeReasonCode)); setReasonError(false); }}>
        <SelectTrigger id={`${ids}-reason`} aria-invalid={reasonError || undefined} aria-describedby={reasonError ? `${ids}-reason-error` : undefined}>
          <SelectValue placeholder={t("reasonPlaceholder")} />
        </SelectTrigger>
        <SelectContent>
          {!required && <SelectItem value={NONE}>{t("reasonPlaceholder")}</SelectItem>}
          {MANUAL_SCHEDULE_CHANGE_REASON_CODES.map((code) => (
            <SelectItem key={code} value={code}>
              {t(`reasons.${code}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {reasonError && (
        <p className="text-xs text-destructive" id={`${ids}-reason-error`}>
          {t("reasonRequired")}
        </p>
      )}
    </div>
  );

  if (done) {
    return (
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="session-editor-result" data-kind={kind}>
        <DialogHeader>
          <DialogTitle>{done.title}</DialogTitle>
          <DialogDescription className="sr-only">{done.title}</DialogDescription>
        </DialogHeader>
        <SessionGuestsResult guests={done.guests} />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    );
  }

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="session-editor" data-kind={kind}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {kind !== "cancel" && (
          <>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${ids}-date`}>{t("date")}</Label>
                <DateInput id={`${ids}-date`} value={date} onValueChange={(v) => { setDate(v); setError(null); }} aria-invalid={fieldError("startsAt") ? true : undefined} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${ids}-start`}>{t("startTime")}</Label>
                <TimeInput id={`${ids}-start`} value={startTime} onValueChange={(v) => { setStartTime(v); setError(null); }} aria-invalid={fieldError("startsAt") ? true : undefined} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${ids}-end`}>{t("endTime")}</Label>
                <TimeInput id={`${ids}-end`} value={endTime} onValueChange={(v) => { setEndTime(v); setError(null); }} aria-invalid={fieldError("endsAt") ? true : undefined} />
              </div>
            </div>
            {fieldError("startsAt") && <p className="text-xs text-destructive">{te(fieldError("startsAt") as never)}</p>}
            {fieldError("endsAt") && (
              <p className="text-xs text-destructive" data-testid="session-editor-ends-error">
                {te(fieldError("endsAt") as never)}
              </p>
            )}
            {timesInvalid && (
              <p className="text-xs text-destructive" role="alert">
                {t("invalidTimes")}
              </p>
            )}
            {pastNote && <p className="text-xs text-muted-foreground">{t("pastNote")}</p>}
            <div className="grid gap-4 md:grid-cols-2">
              {choose("roomId", t("room"), roomId, setRoomId, rooms.map((r) => ({ id: r.id, label: r.name })), t("noRoom"))}
              {choose("teacherId", t("teacher"), teacherId, setTeacherId, teachers.map((x) => ({ id: x.id, label: x.fullName })), t("noTeacher"))}
            </div>
          </>
        )}
        {kind === "cancel" && (
          <>
            {reasonSelect(true)}
            <div className="flex items-start gap-3">
              <input
                id={`${ids}-replacement`}
                type="checkbox"
                className="mt-1 size-5 shrink-0 accent-primary md:size-4"
                checked={addReplacement}
                onChange={(e) => setAddReplacement(e.target.checked)}
              />
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${ids}-replacement`} className="font-normal">
                  {t("addReplacement")}
                </Label>
                {addReplacement && replacementWhen && (
                  <p className="text-xs text-muted-foreground tabular-nums" data-testid="replacement-when">
                    {t("replacementAt", { when: replacementWhen })}
                  </p>
                )}
                {fieldError("addReplacement") && <p className="text-xs text-destructive">{t("replacementNone")}</p>}
              </div>
            </div>
          </>
        )}
        {kind !== "cancel" && reasonSelect(false)}
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
          <Textarea id={`${ids}-note`} className="min-h-16" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          <p className="text-xs text-muted-foreground">{t("noteHint")}</p>
        </div>
        {(kind !== "cancel" || addReplacement) && (
          <ClashPanel
            report={clashReport}
            checking={checking}
            reason={overrideReason}
            onReason={(r) => {
              setOverrideReason(r);
              setOverrideError(false);
            }}
            reasonError={overrideError}
          />
        )}
        {previewFailed && (
          <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="session-preview-failed">
            <p>{t("previewRetryText")}</p>
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => { setAnswer(null); setRetryTick((n) => n + 1); }}>
              {t("previewRetry")}
            </Button>
          </div>
        )}
        {kind !== "add" && <SessionGuestsWarning guests={guests} action={kind} />}
        {error && (!error.fields || Object.keys(error.fields).some((f) => !SHOWN_FIELDS.has(f))) && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="session-editor-error">
            {te(error.code as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {t("close")}
          </Button>
          <Button type="submit" variant={kind === "cancel" ? "destructive" : "default"} disabled={pending || !ready || blocked || checking || previewFailed}>
            {pending ? t("saving") : submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
