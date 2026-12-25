"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { MAX_SLOTS, slotProblems } from "@/features/classes/pattern";
import { summarize } from "@/features/clashes/rules";
import type { ClassClashesDetails, ClashOverrideReasonCode } from "@/features/clashes/types";
import { MAX_CONFIRM_STUDENTS, MAX_PREVIEW_STUDENTS } from "@/features/next-level/rules";
import type { NextLevelProposal, NextLevelStudent, NextLevelView } from "@/features/next-level/types";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { ClashPanel, type ClashPanelReport } from "../clash-panel";
import { RosterClashNotice, clashingStudents } from "./roster-clash-notice";
import { addStudentsToClassAction, confirmMoreNextLevelStudentsAction, confirmNextLevelAction, previewNextLevelAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";
import { isHhMm } from "@/lib/format/date-time-input";
import { TimeInput } from "@/components/ui/time-input";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** The teachers and rooms the proposal form offers (the class's branch). */
export type NextLevelOptions = { teachers: { id: string; fullName: string }[]; rooms: { id: string; name: string; capacity: number }[] };

function useErrorMessage() {
  const te = useTranslations("errors");
  return (error: AppError) => {
    const values: Record<string, string | number> = { ...(error.meta ?? {}) };
    if (typeof values.date === "string") values.date = formatDate(values.date);
    return te(error.code as never, values as never);
  };
}

// Class → Lên trình độ (issue #146): the next-level proposal of a class near the end of its course.
// Before the day it appears: the date. Due: the proposal form (as a new class), the clash panel (#100,
// students' clashes as information) and the students to put forward; "Xác nhận đề xuất" for the owner and
// branch manager only (sales see the form read-only). Confirmed: the new class, each student's status,
// "Xếp lớp" for students already enrolled in the next course and "Xác nhận thêm học viên".
export function NextLevelTab({ view, options }: { view: NextLevelView; options: NextLevelOptions | null }) {
  const t = useTranslations("nextLevel");
  const tc = useTranslations("nextLevel.confirmed");
  const head = (
    <CardHeader>
      <CardTitle>
        <h2 className="text-base font-semibold">{t("title")}</h2>
      </CardTitle>
    </CardHeader>
  );
  if (view.state === "none") {
    return (
      <Card data-testid="class-next-level" data-state="none">
        {head}
        <CardContent className="flex flex-col gap-4">
          <EmptyState title={t("none.title")} description={t("none.body")} />
          {view.successor && (
            <p className="text-sm" data-testid="next-level-successor-none">
              <span className="text-muted-foreground">{t("none.successor")} </span>
              <Link href={`/staff/classes/${view.successor.id}`} className="inline-flex min-h-touch items-center font-medium text-primary underline underline-offset-4 md:min-h-0" aria-label={tc("open", { code: view.successor.code })} data-testid="next-level-successor-link">
                {view.successor.code}
              </Link>
            </p>
          )}
        </CardContent>
      </Card>
    );
  }
  if (view.state === "not_yet") {
    return (
      <Card data-testid="class-next-level" data-state="not_yet">
        {head}
        <CardContent className="flex flex-col gap-1">
          <p className="font-medium" data-testid="next-level-not-yet">
            {t("notYet.title", { date: formatDate(view.availableFrom!) })}
          </p>
          <p className="text-sm text-muted-foreground">{t("notYet.body", { course: view.nextCourse!.name, last: formatDate(view.class.lastSessionDate!) })}</p>
        </CardContent>
      </Card>
    );
  }
  if (view.state === "due" && view.proposal) return <ProposalForm view={view} proposal={view.proposal} options={options} head={head} />;
  return <ConfirmedPanel view={view} head={head} />;
}

type SlotDraft = { weekday: number; startTime: string; endTime: string; key: number };
type Answer = { key: string; report: ClashPanelReport | null; error: AppError | null };

function ProposalForm({ view, proposal, options, head }: { view: NextLevelView; proposal: NextLevelProposal; options: NextLevelOptions | null; head: React.ReactNode }) {
  const t = useTranslations("nextLevel");
  const tf = useTranslations("nextLevel.fields");
  const tw = useTranslations("classes.weekday");
  const errorMessage = useErrorMessage();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [startDate, setStartDate] = useState(proposal.startDate);
  const [slots, setSlots] = useState<SlotDraft[]>(proposal.slots.map((s, i) => ({ ...s, key: i })));
  const [nextKey, setNextKey] = useState(proposal.slots.length);
  const [teacherId, setTeacherId] = useState(proposal.teacherId ?? "");
  const [roomId, setRoomId] = useState(proposal.roomId ?? "");
  const [code, setCode] = useState(proposal.code);
  const [name, setName] = useState(proposal.name);
  const [maxStudents, setMaxStudents] = useState(String(proposal.maxStudents));
  const [minStudents, setMinStudents] = useState(proposal.minStudents === null ? "" : String(proposal.minStudents));
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(view.students.filter((s) => s.defaultTicked).map((s) => s.studentId)));
  const [reason, setReason] = useState<ClashOverrideReasonCode | "">("");
  const [reasonError, setReasonError] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const canConfirm = view.canConfirm;

  const slotsInput = slots.map(({ weekday, startTime, endTime }) => ({ weekday, startTime, endTime }));
  const maxNumber = Number(maxStudents);
  const complete =
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    slots.every((s) => isHhMm(s.startTime) && isHhMm(s.endTime)) &&
    slotProblems(slotsInput).length === 0 &&
    Number.isInteger(maxNumber) &&
    maxNumber >= 1;
  const previewStudents = view.students.filter((s) => ticked.has(s.studentId)).map((s) => s.studentId).slice(0, MAX_PREVIEW_STUDENTS);
  const keyOf = (parts: unknown[]) => JSON.stringify(parts);
  const initialKey = keyOf([proposal.startDate, proposal.slots.map((s) => [s.weekday, s.startTime, s.endTime]), proposal.teacherId ?? "", proposal.roomId ?? "", String(proposal.maxStudents), view.students.filter((s) => s.defaultTicked).map((s) => s.studentId).slice(0, MAX_PREVIEW_STUDENTS)]);
  const requestKey = complete ? keyOf([startDate, slots.map((s) => [s.weekday, s.startTime, s.endTime]), teacherId, roomId, maxStudents, previewStudents]) : null;
  const [answer, setAnswer] = useState<Answer | null>({ key: initialKey, report: proposal.preview, error: null });
  useEffect(() => {
    if (requestKey === null || answer?.key === requestKey) return;
    let live = true;
    const timer = setTimeout(async () => {
      let next: Answer;
      try {
        const result = await previewNextLevelAction({
          classId: view.class.id,
          startDate,
          slots: slotsInput,
          teacherId: teacherId || null,
          roomId: roomId || null,
          maxStudents: maxNumber,
          studentIds: previewStudents,
        });
        next = result.ok ? { key: requestKey, report: result.data, error: null } : { key: requestKey, report: null, error: result.error };
      } catch {
        next = { key: requestKey, report: null, error: { code: "internal" } };
      }
      if (live) setAnswer(next);
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The request key stands for every input of the question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);
  const current = answer && answer.key === requestKey ? answer : null;
  const checking = requestKey !== null && current === null;
  const report = current?.report ?? null;
  const summary = report ? summarize(report.clashes, report.canOverride) : null;
  const clashBlocked = !!summary && (summary.blocked || (summary.needsOverride && !summary.canOverride));
  const needsReason = !!summary && !summary.blocked && summary.needsOverride && summary.canOverride;
  const scheduleLater = !teacherId || !roomId;
  const overCapacity = !!roomId && options?.rooms.find((r) => r.id === roomId) ? Number(maxStudents) > options.rooms.find((r) => r.id === roomId)!.capacity : false;
  const tooMany = ticked.size > MAX_CONFIRM_STUDENTS;
  const valid = code.trim() !== "" && name.trim() !== "" && ticked.size > 0 && !tooMany;

  function touch() {
    setError(null);
  }
  function setSlot(key: number, patch: Partial<SlotDraft>) {
    setSlots((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
    touch();
  }
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (needsReason && !reason) return setReasonError(true);
    setReasonError(false);
    startTransition(async () => {
      let result;
      try {
        result = await confirmNextLevelAction({
          classId: view.class.id,
          code,
          name,
          startDate,
          slots: slotsInput,
          teacherId: teacherId || null,
          roomId: roomId || null,
          maxStudents: maxNumber,
          minStudents: minStudents.trim() === "" ? null : Number(minStudents),
          studentIds: view.students.filter((s) => ticked.has(s.studentId)).map((s) => s.studentId),
          clashOverride: needsReason && reason ? { reasonCode: reason } : undefined,
        });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        // A refusal for clashes (the preview was stale): show them in the panel.
        const details = result.error.code === "classes.clashes" ? (result.error.details as ClassClashesDetails | undefined) : undefined;
        if (details && requestKey !== null) {
          setAnswer({ key: requestKey, report: { clashes: details.clashes, canOverride: details.canOverride, timeZone: details.timeZone ?? report?.timeZone ?? "Asia/Ho_Chi_Minh", travelBufferMinutes: report?.travelBufferMinutes, sessionCount: report?.sessionCount }, error: null });
        }
        return setError(result.error);
      }
      const d = result.data;
      toast.success(d.scheduled ? t("doneScheduled", { code, sessions: d.sessions, students: d.confirmed, renewals: d.renewalsOpened }) : t("doneLater", { code, students: d.confirmed, renewals: d.renewalsOpened }));
    });
  }

  const fieldError = (n: string) => error?.fields?.[n];
  const pick = (id: string, value: string, set: (v: string) => void, items: { id: string; label: string }[], label: string) => (
    <Select value={value || "none"} onValueChange={(v) => { set(v === "none" ? "" : v); touch(); }} disabled={!canConfirm}>
      <SelectTrigger id={id} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="none">{tf("choose")}</SelectItem>
        {items.map((x) => (
          <SelectItem key={x.id} value={x.id}>
            {x.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <Card data-testid="class-next-level" data-state="due">
      {head}
      <CardContent>
        <form className="flex min-w-0 flex-col gap-5" onSubmit={submit} noValidate>
          <p className="text-sm text-muted-foreground" data-testid="next-level-description">
            {t("due.description", { course: view.nextCourse!.name, last: formatDate(view.class.lastSessionDate!) })}
          </p>
          {!canConfirm && (
            <p className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="next-level-read-only">
              {t("readOnly")}
            </p>
          )}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-course`}>{tf("nextCourse")}</Label>
              <Input id={`${ids}-course`} value={view.nextCourse!.name} readOnly disabled data-testid="next-level-course" />
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-startDate`}>{tf("startDate")}</Label>
              <DateInput id={`${ids}-startDate`} value={startDate} disabled={!canConfirm} onValueChange={(v) => { setStartDate(v); touch(); }} aria-invalid={fieldError("startDate") ? true : undefined} />
              <p className="text-xs text-muted-foreground">{tf("startDateHint")}</p>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-code`}>{tf("code")}</Label>
              <Input id={`${ids}-code`} value={code} maxLength={30} disabled={!canConfirm} onChange={(e) => { setCode(e.target.value); touch(); }} aria-invalid={fieldError("code") ? true : undefined} />
              {fieldError("code") && <p className="text-xs text-destructive">{errorMessage({ code: fieldError("code")! })}</p>}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-name`}>{tf("name")}</Label>
              <Input id={`${ids}-name`} value={name} maxLength={120} disabled={!canConfirm} onChange={(e) => { setName(e.target.value); touch(); }} />
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-teacher`}>{tf("teacher")}</Label>
              {pick(`${ids}-teacher`, teacherId, setTeacherId, (options?.teachers ?? []).map((x) => ({ id: x.id, label: x.fullName })), tf("teacher"))}
              {proposal.teacherBusy && !teacherId && (
                <p className="text-xs text-muted-foreground" data-testid="next-level-teacher-busy">
                  {t("teacherBusy")}
                </p>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-room`}>{tf("room")}</Label>
              {pick(`${ids}-room`, roomId, setRoomId, (options?.rooms ?? []).map((r) => ({ id: r.id, label: tf("roomOption", { name: r.name, count: r.capacity }) })), tf("room"))}
              {proposal.roomBusy && !roomId && (
                <p className="text-xs text-muted-foreground" data-testid="next-level-room-busy">
                  {t("roomBusy")}
                </p>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-max`}>{tf("max")}</Label>
              <Input id={`${ids}-max`} type="number" inputMode="numeric" min={1} max={500} value={maxStudents} disabled={!canConfirm} onChange={(e) => { setMaxStudents(e.target.value); touch(); }} aria-invalid={fieldError("maxStudents") ? true : undefined} />
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${ids}-min`}>{tf("min")}</Label>
              <Input id={`${ids}-min`} type="number" inputMode="numeric" min={1} max={500} value={minStudents} disabled={!canConfirm} onChange={(e) => { setMinStudents(e.target.value); touch(); }} aria-invalid={fieldError("minStudents") ? true : undefined} />
              {fieldError("minStudents") && <p className="text-xs text-destructive">{errorMessage({ code: fieldError("minStudents")! })}</p>}
            </div>
          </div>

          <fieldset className="flex flex-col gap-3 rounded-md border p-3" disabled={!canConfirm}>
            <legend className="px-1 text-sm font-medium">{tf("pattern")}</legend>
            {slots.map((s, i) => (
              <div key={s.key} role="group" aria-label={tf("slot", { n: i + 1 })} className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1fr_1fr_1fr_auto]">
                <div className="col-span-2 flex flex-col gap-1 md:col-span-1">
                  <Label htmlFor={`${ids}-s${s.key}-weekday`}>{tf("weekday")}</Label>
                  <Select value={String(s.weekday)} onValueChange={(v) => setSlot(s.key, { weekday: Number(v) })}>
                    <SelectTrigger id={`${ids}-s${s.key}-weekday`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WEEKDAYS.map((d) => (
                        <SelectItem key={d} value={String(d)}>
                          {tw(String(d) as never)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${ids}-s${s.key}-start`}>{tf("startTime")}</Label>
                  <TimeInput id={`${ids}-s${s.key}-start`} value={s.startTime} onValueChange={(v) => setSlot(s.key, { startTime: v })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${ids}-s${s.key}-end`}>{tf("endTime")}</Label>
                  <TimeInput id={`${ids}-s${s.key}-end`} value={s.endTime} onValueChange={(v) => setSlot(s.key, { endTime: v })} />
                </div>
                {slots.length > 1 && (
                  <Button type="button" variant="ghost" size="icon" className="col-span-2 min-h-touch w-full md:col-span-1 md:w-10" aria-label={tf("removeSlot", { n: i + 1 })} onClick={() => { setSlots((xs) => xs.filter((x) => x.key !== s.key)); touch(); }}>
                    <Trash2Icon aria-hidden />
                  </Button>
                )}
              </div>
            ))}
            {slots.length < MAX_SLOTS && (
              <Button
                type="button"
                variant="outline"
                className="min-h-touch self-start md:min-h-0"
                onClick={() => {
                  const last = slots[slots.length - 1];
                  setSlots((xs) => [...xs, { weekday: last ? Math.min(7, last.weekday + 2) : 1, startTime: last?.startTime ?? "", endTime: last?.endTime ?? "", key: nextKey }]);
                  setNextKey((k) => k + 1);
                  touch();
                }}
              >
                <PlusIcon aria-hidden />
                {tf("addSlot")}
              </Button>
            )}
          </fieldset>

          {scheduleLater && (
            <p role="status" className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="next-level-schedule-later">
              {t("scheduleLater")}
            </p>
          )}
          {overCapacity && (
            <p role="status" className="text-xs text-muted-foreground">
              {t("overCapacity")}
            </p>
          )}
          <ClashPanel report={report} checking={checking} reason={reason} onReason={(r) => { setReason(r); setReasonError(false); }} reasonError={reasonError} />

          <fieldset className="flex min-w-0 flex-col gap-1" disabled={!canConfirm}>
            <legend className="mb-1 text-sm font-medium">{t("students.legend")}</legend>
            <p className="text-xs text-muted-foreground">{t("students.hint")}</p>
            <p className="text-xs text-muted-foreground">{t("students.studentClashes")}</p>
            {view.students.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("students.none")}</p>
            ) : (
              <ul className="flex max-h-96 flex-col overflow-y-auto rounded-md border" data-testid="next-level-students">
                {view.students.map((s) => (
                  <li key={s.studentId} className="border-b last:border-b-0" data-student-code={s.studentCode}>
                    <label className="flex min-h-touch cursor-pointer items-start gap-3 px-3 py-2 text-sm md:min-h-10">
                      <input
                        type="checkbox"
                        className="mt-1 size-4 accent-primary"
                        checked={ticked.has(s.studentId)}
                        onChange={(ev) =>
                          setTicked((prev) => {
                            const next = new Set(prev);
                            if (ev.target.checked) next.add(s.studentId);
                            else next.delete(s.studentId);
                            return next;
                          })
                        }
                        data-student={s.studentCode}
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-medium">{s.fullName}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">{s.studentCode}</span>
                        <StudentTags student={s} />
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-sm tabular-nums" aria-live="polite" data-testid="next-level-selected">
              {tooMany ? t("students.selectedMax", { count: ticked.size, max: MAX_CONFIRM_STUDENTS }) : t("students.selected", { count: ticked.size })}
            </p>
          </fieldset>

          {error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="next-level-error">
              {errorMessage(error)}
            </p>
          )}
          {canConfirm && (
            <div className="flex justify-end">
              <Button type="submit" className="h-touch md:h-10" disabled={pending || !complete || checking || clashBlocked || !valid} data-testid="next-level-confirm">
                {pending ? t("confirming") : t("confirm")}
              </Button>
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/** Renewal status, "Đã ghi danh khóa tiếp" and the next class's waiting and placed marks of one student. */
function StudentTags({ student }: { student: NextLevelStudent }) {
  const t = useTranslations("nextLevel.tag");
  const tr = useTranslations("renewals.status");
  return (
    <span className="flex flex-wrap gap-1" data-testid="next-level-tags">
      {student.renewal && (
        <Badge variant={student.renewal.status === "lost" ? "outline" : "secondary"} data-tag="renewal">
          {t("renewal", { status: tr(student.renewal.status as never) })}
        </Badge>
      )}
      {student.nextEnrolmentId && (
        <Badge variant="success" data-tag="enrolled-next">
          {t("enrolledNext")}
        </Badge>
      )}
      {student.waiting?.status === "waiting" && (
        <Badge variant="warning" data-tag="waiting">
          {student.waiting.offeredAt ? t("offered") : t("waiting")}
        </Badge>
      )}
      {student.waiting?.status === "withdrawn" && (
        <Badge variant="outline" data-tag="withdrawn">
          {t("withdrawn")}
        </Badge>
      )}
      {student.placed && (
        <Badge variant="success" data-tag="placed">
          {t("placed")}
        </Badge>
      )}
    </span>
  );
}

function ConfirmedPanel({ view, head }: { view: NextLevelView; head: React.ReactNode }) {
  const t = useTranslations("nextLevel");
  const tc = useTranslations("nextLevel.confirmed");
  const ts = useTranslations("classes.status");
  const errorMessage = useErrorMessage();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const successor = view.successor!;
  const canPlaceClass = view.canConfirm && (successor.status === "planned" || successor.status === "open");
  const joinedOn = view.today > successor.startDate ? view.today : successor.startDate;
  const placeable = view.students.filter((s) => s.nextEnrolmentId && !s.placed);
  const addable = view.students.filter((s) => s.waiting?.status !== "waiting" && !s.placed);

  function place(students: NextLevelStudent[]) {
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await addStudentsToClassAction({ classId: successor.id, enrolmentIds: students.map((s) => s.nextEnrolmentId!), joinedOn });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(tc("placed", { count: result.data.added, code: successor.code }));
      router.refresh();
    });
  }

  return (
    <Card data-testid="class-next-level" data-state="confirmed">
      {head}
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 rounded-md border p-3" data-testid="next-level-successor">
          <p className="text-sm font-medium">{tc("title")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/staff/classes/${successor.id}`} className="font-medium text-primary underline underline-offset-4" aria-label={tc("open", { code: successor.code })} data-testid="next-level-successor-link">
              {successor.code}
            </Link>
            <Badge variant={successor.status === "open" ? "success" : "secondary"}>{ts(successor.status)}</Badge>
            {successor.unscheduled && <Badge variant="outline">{tc("unscheduled")}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">{successor.name}</p>
          <p className="text-sm text-muted-foreground tabular-nums" data-testid="next-level-waiting-count">
            {tc("waitingCount", { count: successor.waitingCount })}
          </p>
        </div>
        {view.canConfirm && (
          <div className="flex flex-wrap gap-2">
            {canPlaceClass && placeable.length > 0 && (
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => place(placeable.slice(0, 50))} data-testid="next-level-place-all">
                {tc("placeAll", { count: Math.min(placeable.length, 50) })}
              </Button>
            )}
            {successor.status === "planned" ? (
              <Button type="button" className="h-touch md:h-10" onClick={() => setAdding(true)} disabled={addable.length === 0} data-testid="next-level-add-more">
                {tc("addMore")}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">{tc("addMoreClosed")}</p>
            )}
          </div>
        )}
        {view.canConfirm && placeable.length > 0 && <p className="text-xs text-muted-foreground">{tc("enrolHint")}</p>}
        {error && error.code === "classes.clashes" && clashingStudents(error).length > 0 ? (
          <RosterClashNotice classId={successor.id} names={clashingStudents(error)} testId="next-level-place-clash" />
        ) : (
          error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {errorMessage(error)}
            </p>
          )
        )}
        <ul className="flex flex-col rounded-md border" aria-label={t("caption")} data-testid="next-level-students">
          {view.students.map((s) => (
            <li key={s.studentId} className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-sm last:border-b-0" data-student-code={s.studentCode}>
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">{s.fullName}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{s.studentCode}</span>
                <StudentTags student={s} />
              </span>
              {canPlaceClass && s.nextEnrolmentId && !s.placed && (
                <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-0" disabled={pending} aria-label={tc("placeLabel", { name: s.fullName, code: successor.code })} onClick={() => place([s])} data-testid="next-level-place">
                  {tc("place")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
      <Dialog open={adding} onOpenChange={setAdding}>
        {adding && <AddMoreDialog view={view} candidates={addable} onDone={() => setAdding(false)} />}
      </Dialog>
    </Card>
  );
}

/** "Xác nhận thêm học viên": students of the class not yet on the next class's list. */
function AddMoreDialog({ view, candidates, onDone }: { view: NextLevelView; candidates: NextLevelStudent[]; onDone: () => void }) {
  const t = useTranslations("nextLevel.more");
  const tt = useTranslations("nextLevel");
  const errorMessage = useErrorMessage();
  const [pending, startTransition] = useTransition();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(candidates.filter((s) => s.defaultTicked).map((s) => s.studentId)));
  const [error, setError] = useState<AppError | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await confirmMoreNextLevelStudentsAction({ classId: view.class.id, studentIds: [...ticked] });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("done", { confirmed: result.data.confirmed, renewals: result.data.renewalsOpened }));
      onDone();
    });
  }
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="next-level-more-dialog">
      <DialogHeader>
        <DialogTitle>{t("title", { code: view.successor!.code })}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <form className="flex min-w-0 flex-col gap-4" onSubmit={submit} noValidate>
        {candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <ul className="flex max-h-72 flex-col overflow-y-auto rounded-md border">
            {candidates.map((s) => (
              <li key={s.studentId} className="border-b last:border-b-0">
                <label className="flex min-h-touch cursor-pointer items-start gap-3 px-3 py-2 text-sm md:min-h-10">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 accent-primary"
                    checked={ticked.has(s.studentId)}
                    onChange={(ev) =>
                      setTicked((prev) => {
                        const next = new Set(prev);
                        if (ev.target.checked) next.add(s.studentId);
                        else next.delete(s.studentId);
                        return next;
                      })
                    }
                    data-student={s.studentCode}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="font-medium">{s.fullName}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{s.studentCode}</span>
                    <StudentTags student={s} />
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm tabular-nums" aria-live="polite">
          {tt("students.selected", { count: ticked.size })}
        </p>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button type="submit" className="h-touch md:h-10" disabled={pending || ticked.size === 0} data-testid="next-level-more-submit">
            {ticked.size > 0 ? t("submit", { count: ticked.size }) : t("submitNone")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
