"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ClashPanel, type ClashPanelReport } from "@/app/staff/classes/clash-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { StaffRole } from "@/db/schema";
import { toLocal } from "@/features/classes/plan";
import { groupOptionsByDay, seatsLeft, type MakeupSessionOption } from "@/features/classes/makeup-rules";
import type { ClassClashesDetails, ClashOverrideReasonCode } from "@/features/clashes/types";
import { endFromLength, makeupDoneKey } from "@/features/makeup-credits/scheduling-rules";
import { SEPARATE_MAX_MINUTES, SEPARATE_MIN_MINUTES, type MakeupOptions, type MakeupScheduled, type SeparateOptions } from "@/features/makeup-credits/scheduling-types";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { daysInclusive, formatDate, fromLocalInput, todayIn } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { getMakeupOptionsAction, getSeparateMakeupOptionsAction, scheduleMakeupAction } from "../makeup-actions";
import { DateInput } from "@/components/ui/date-input";
import { TimeInput } from "@/components/ui/time-input";

// Schedule a make-up credit (issue #126 AC1-AC3, AC5): a modal at 1280 px and a full-screen sheet at
// 375 px. Tab "Buổi học cùng khóa": the server's list (same course, same lesson first, free seats),
// the student clash panel (#100; managers pass with a reason) and the confirmation to the family.
// Tab "Buổi học bù riêng": a date, time and length, the free rooms and the branch's teachers (a busy
// one is only a warning). The same dialog moves a booked credit. A class that filled meanwhile
// asks the owner or a branch manager for a reason; sales are told it is full.

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";
const CAPACITY_REASONS: OverrideReasonCode[] = ["family_request", "manager_decision", "other"];
const isManager = (role: StaffRole) => role === "owner" || role === "branch_manager";

type Load = { options: MakeupOptions } | { error: AppError } | null;
type Tab = "session" | "separate";

export function ScheduleMakeupDialog({
  creditId,
  studentName,
  role,
  consentGranted,
  timeZone,
  mode,
  size = "sm",
}: {
  creditId: string;
  studentName: string;
  role: StaffRole;
  /** The student's latest messages consent is granted: a confirmation can be sent. */
  consentGranted: boolean;
  timeZone: string;
  mode: "schedule" | "move";
  size?: "sm" | "default";
}) {
  const t = useTranslations("makeupScheduling");
  const te = useTranslations("errors");
  const tw = useTranslations("classes.weekdayShort");
  const tr = useTranslations("classes.roster.reason");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [load, setLoad] = useState<Load>(null);
  const [tab, setTab] = useState<Tab>("session");
  const [sessionId, setSessionId] = useState("");
  // #422 item 4: "" = a new separate lesson, otherwise the id of a separate lesson already booked that this student joins.
  const [sharedId, setSharedId] = useState("");
  const [send, setSend] = useState(true);
  const [error, setError] = useState<AppError | null>(null);
  const [clash, setClash] = useState<ClashPanelReport | null>(null);
  const [clashReason, setClashReason] = useState<ClashOverrideReasonCode | "">("");
  const [clashReasonMissing, setClashReasonMissing] = useState(false);
  const [capacityReason, setCapacityReason] = useState<OverrideReasonCode | "">("");
  const [capacityAsked, setCapacityAsked] = useState(false);
  const [capacityMissing, setCapacityMissing] = useState(false);
  // Separate lesson
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [minutes, setMinutes] = useState("");
  const [roomId, setRoomId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [fetched, setFetched] = useState<{ key: string; value: SeparateOptions | { error: AppError } } | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setLoad(null);
      setTab("session");
      setSessionId("");
      setSharedId("");
      setSend(true);
      setError(null);
      setClash(null);
      setClashReason("");
      setClashReasonMissing(false);
      setCapacityReason("");
      setCapacityAsked(false);
      setCapacityMissing(false);
      setDate("");
      setTime("");
      setMinutes("");
      setRoomId("");
      setTeacherId("");
      setFetched(null);
    }
    setOpen(next);
  }

  useEffect(() => {
    if (!open) return;
    let live = true;
    (async () => {
      let result: Result<MakeupOptions>;
      try {
        result = await getMakeupOptionsAction({ creditId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!live) return;
      if (result.ok) {
        setLoad({ options: result.data });
        setMinutes(String(result.data.separate.sessionMinutes));
        // No suitable session: start on the separate tab (AC3).
        if (result.data.sessions.length === 0) setTab("separate");
      } else setLoad({ error: result.error });
    })();
    return () => {
      live = false;
    };
  }, [open, creditId]);

  const options = load && "options" in load ? load.options : null;
  const lengthMinutes = /^\d+$/.test(minutes.trim()) ? Number(minutes) : null;
  const startsAt = useMemo(() => (date && time ? fromLocalInput(`${date}T${time}`, timeZone) : null), [date, time, timeZone]);
  const endsAt = startsAt && lengthMinutes ? endFromLength(startsAt, lengthMinutes) : null;
  const lengthOk = lengthMinutes !== null && lengthMinutes >= SEPARATE_MIN_MINUTES && lengthMinutes <= SEPARATE_MAX_MINUTES;
  const startKey = startsAt && endsAt && lengthOk ? `${startsAt.toISOString()}|${endsAt.toISOString()}` : "";

  // Free rooms and teachers for the typed time (debounced).
  useEffect(() => {
    if (!open || tab !== "separate" || !startKey) return;
    let live = true;
    const [from, to] = startKey.split("|");
    const timer = setTimeout(async () => {
      let result: Result<SeparateOptions>;
      try {
        result = await getSeparateMakeupOptionsAction({ creditId, startsAt: from, endsAt: to });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!live) return;
      if (result.ok) {
        setFetched({ key: startKey, value: result.data });
        setRoomId((r) => (result.data.rooms.some((x) => x.id === r) ? r : ""));
      } else setFetched({ key: startKey, value: { error: result.error } });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, tab, startKey, creditId]);

  // Only the answer for the time now typed (an older answer is ignored).
  const separate = fetched && fetched.key === startKey ? fetched.value : null;
  const sharedLessons = options?.shared ?? [];
  const selected = options?.sessions.find((s) => s.classSessionId === sessionId) ?? null;
  const teacher = separate && "teachers" in separate ? separate.teachers.find((x) => x.id === teacherId) ?? null : null;
  const today = todayIn(timeZone);
  const needsCapacityReason = capacityAsked && isManager(role);

  const when = (s: MakeupSessionOption) => {
    const start = toLocal(new Date(s.startsAt), timeZone);
    return `${start.time}–${toLocal(new Date(s.endsAt), timeZone).time}`;
  };
  const dayHeading = (day: string) => {
    const wd = toLocal(new Date(`${day}T12:00:00Z`), "UTC").weekday;
    return t("dayHeading", { weekday: tw(String(wd) as never), date: formatDate(day) });
  };

  function reset() {
    setClash(null);
    setClashReason("");
    setClashReasonMissing(false);
    setError(null);
  }

  function submit() {
    if (inFlight.current || !options) return;
    setError(null);
    const needsClashReason = clash !== null && clash.canOverride && clash.clashes.some((c) => c.severity === "override");
    if (tab === "session") {
      if (!selected) {
        setError({ code: "validation.invalid", fields: { classSessionId: "validation.invalid" } });
        return;
      }
    } else if (sharedId) {
      if (!sharedLessons.some((x) => x.roomBookingId === sharedId)) {
        setError({ code: "validation.invalid", fields: { separate: "validation.invalid" } });
        return;
      }
    } else if (!startsAt || !endsAt || !lengthOk || !roomId || !teacherId) {
      setError({ code: "validation.invalid", fields: { separate: "validation.invalid" } });
      return;
    }
    if (needsClashReason && !clashReason) {
      setClashReasonMissing(true);
      return;
    }
    if (needsCapacityReason && !capacityReason) {
      setCapacityMissing(true);
      return;
    }
    const target =
      tab === "session"
        ? { kind: "session" as const, classSessionId: selected!.classSessionId, ...(needsCapacityReason && capacityReason ? { reasonCode: capacityReason } : {}) }
        : sharedId
          ? { kind: "shared" as const, roomBookingId: sharedId }
          : { kind: "separate" as const, roomId, teacherId, startsAt: startsAt!.toISOString(), endsAt: endsAt!.toISOString() };
    inFlight.current = true;
    startTransition(async () => {
      let result: Result<MakeupScheduled>;
      try {
        result = await scheduleMakeupAction({
          creditId,
          version: options.credit.version,
          target,
          ...(needsClashReason && clashReason ? { clashOverride: { reasonCode: clashReason } } : {}),
          sendConfirmation: tab === "session" ? send && consentGranted : false,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        const d = result.data;
        if (d.booked.kind === "separate") toast.success(t(d.moved ? "done.separateMoved" : "done.separate"));
        else toast.success(t(makeupDoneKey(d) as never));
        setOpen(false);
        return;
      }
      if (result.error.code === "makeup.clashes") {
        const d = result.error.details as ClassClashesDetails | undefined;
        if (d) {
          setClash({ clashes: d.clashes, canOverride: d.canOverride, timeZone: d.timeZone ?? timeZone });
          return;
        }
      }
      if (result.error.code === "classes.override_reason_required" || result.error.code === "classes.class_full") {
        if (isManager(role)) {
          setCapacityAsked(true);
          setError(result.error);
          return;
        }
      }
      setError(result.error);
    });
  }

  const generalError = error && !error.fields ? error : null;
  const errorText = (e: AppError) => {
    if (e.code === "classes.clash_override_not_allowed") return t("clashOverrideNotAllowed");
    const values: Record<string, string | number> = { ...(e.meta ?? {}) } as never;
    return te(e.code as never, values as never);
  };
  const title = mode === "move" ? t("dialog.moveTitle") : t("dialog.title");
  const loadError = load && "error" in load ? load.error : null;
  const canSubmit = !pending && options !== null && (clash === null || clash.canOverride);
  const sessionsEmpty = options !== null && options.sessions.length === 0;

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button
        type="button"
        size={size}
        variant={mode === "move" ? "outline" : "default"}
        className="h-touch md:h-8"
        onClick={() => openChange(true)}
        data-testid={mode === "move" ? "makeup-move" : "makeup-schedule"}
      >
        {mode === "move" ? t("move") : t("schedule")}
      </Button>
      <DialogContent
        className="max-h-dvh content-start overflow-y-auto max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none sm:max-h-[90dvh] sm:max-w-2xl"
        data-testid="makeup-dialog"
        onInteractOutside={(e) => pending && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {options ? t("dialog.description", { name: studentName, course: options.credit.courseName, date: formatDate(options.credit.missedOn) }) : t("dialog.descriptionShort", { name: studentName })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {load === null && (
            <p className="text-sm text-muted-foreground" data-testid="makeup-loading">
              {t("loading")}
            </p>
          )}
          {loadError && (
            <p className="text-sm text-destructive" role="alert" data-testid="makeup-load-error">
              {loadError.code === "auth.forbidden" || loadError.code === "not_found" || loadError.code === "makeup.credit_not_available" ? te(loadError.code as never) : t("loadError")}
            </p>
          )}
          {options && (
            <>
              {options.credit.scheduled && (
                <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="makeup-current">
                  {options.credit.scheduled.kind === "session"
                    ? t("current.session", {
                        date: formatDate(options.credit.scheduled.day),
                        time: `${toLocal(new Date(options.credit.scheduled.startsAt), timeZone).time}–${toLocal(new Date(options.credit.scheduled.endsAt), timeZone).time}`,
                        code: options.credit.scheduled.classCode,
                        name: options.credit.scheduled.className,
                      })
                    : t("current.separate", {
                        date: formatDate(options.credit.scheduled.day),
                        time: `${toLocal(new Date(options.credit.scheduled.startsAt), timeZone).time}–${toLocal(new Date(options.credit.scheduled.endsAt), timeZone).time}`,
                        room: options.credit.scheduled.roomName,
                      })}
                </p>
              )}
              <div role="tablist" aria-label={t("tabs.label")} className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
                {(["session", "separate"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    id={`${ids}-tab-${k}`}
                    aria-selected={tab === k}
                    aria-controls={`${ids}-panel-${k}`}
                    className={cn(
                      "min-h-touch rounded px-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9",
                      tab === k ? "bg-background shadow-sm" : "text-muted-foreground",
                    )}
                    onClick={() => {
                      setTab(k);
                      reset();
                    }}
                    data-testid={`makeup-tab-${k}`}
                  >
                    {t(`tabs.${k}`)}
                  </button>
                ))}
              </div>

              {tab === "session" && (
                <div role="tabpanel" id={`${ids}-panel-session`} aria-labelledby={`${ids}-tab-session`} className="flex flex-col gap-3">
                  {sessionsEmpty ? (
                    <p className="text-sm text-muted-foreground" data-testid="makeup-empty">
                      {t("sessions.empty", { days: daysInclusive(options.window.from, options.window.to) })}
                    </p>
                  ) : (
                    <fieldset className="flex flex-col gap-3" aria-describedby={error?.fields?.classSessionId ? `${ids}-pick-error` : undefined}>
                      <legend className="text-sm font-medium">{t("sessions.legend")}</legend>
                      <div className="flex max-h-[45dvh] flex-col gap-3 overflow-y-auto" data-testid="makeup-sessions">
                        {groupOptionsByDay(options.sessions).map((g) => (
                          <div key={g.day} className="flex flex-col gap-2">
                            <h3 className="text-sm font-semibold tabular-nums">{dayHeading(g.day)}</h3>
                            <ul className="flex flex-col gap-2">
                              {g.items.map((s) => {
                                const id = `${ids}-s-${s.classSessionId}`;
                                return (
                                  <li key={s.classSessionId}>
                                    <label
                                      htmlFor={id}
                                      className={cn(
                                        "flex min-h-touch cursor-pointer items-start gap-3 rounded-md border p-3 text-sm md:min-h-0",
                                        sessionId === s.classSessionId && "border-primary bg-primary/5",
                                      )}
                                      data-testid="makeup-session"
                                      data-session-id={s.classSessionId}
                                      data-class-code={s.classCode}
                                      data-same-lesson={s.sameLesson}
                                    >
                                      <input
                                        id={id}
                                        type="radio"
                                        name={`${ids}-session`}
                                        className="mt-1 size-4"
                                        checked={sessionId === s.classSessionId}
                                        onChange={() => {
                                          setSessionId(s.classSessionId);
                                          reset();
                                        }}
                                      />
                                      <span className="flex min-w-0 flex-col gap-0.5">
                                        <span className="flex flex-wrap items-center gap-2">
                                          <span className="font-medium break-words">
                                            {s.classCode} · {s.className}
                                          </span>
                                          {s.sameLesson && (
                                            <Badge variant="success" data-testid="makeup-same-lesson">
                                              {t("sessions.sameLesson")}
                                            </Badge>
                                          )}
                                        </span>
                                        <span className="tabular-nums">{when(s)}</span>
                                        {s.lessonNo !== null && s.lessonTitle && (
                                          <span className="text-muted-foreground">{t("sessions.lesson", { no: s.lessonNo, title: s.lessonTitle })}</span>
                                        )}
                                        <span className="text-muted-foreground">
                                          {[s.roomName ? t("sessions.room", { room: s.roomName }) : null, s.teacherName ? t("sessions.teacher", { name: s.teacherName }) : null]
                                            .filter(Boolean)
                                            .join(" · ")}
                                        </span>
                                        <span className="tabular-nums text-muted-foreground" data-testid="makeup-seats">
                                          {t("sessions.seats", { count: seatsLeft(s) })}
                                        </span>
                                      </span>
                                    </label>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                      {options.more && <p className="text-xs text-muted-foreground">{t("sessions.more")}</p>}
                      {error?.fields?.classSessionId && (
                        <p className="text-sm text-destructive" id={`${ids}-pick-error`}>
                          {t("sessions.pick")}
                        </p>
                      )}
                    </fieldset>
                  )}
                  {needsCapacityReason && (
                    <div className="flex flex-col gap-1.5">
                      <p className="text-sm">{t("overMaxHint")}</p>
                      <Label htmlFor={`${ids}-reason`}>{t("overMaxReason")}</Label>
                      <select
                        id={`${ids}-reason`}
                        className={nativeSelect}
                        value={capacityReason}
                        aria-invalid={capacityMissing || undefined}
                        onChange={(e) => {
                          setCapacityReason(e.target.value as OverrideReasonCode | "");
                          setCapacityMissing(false);
                        }}
                        data-testid="makeup-over-reason"
                      >
                        <option value="">{t("reasonPlaceholder")}</option>
                        {CAPACITY_REASONS.map((r) => (
                          <option key={r} value={r}>
                            {tr(r)}
                          </option>
                        ))}
                      </select>
                      {capacityMissing && <p className="text-sm text-destructive">{t("reasonError")}</p>}
                    </div>
                  )}
                </div>
              )}

              {tab === "separate" && (
                <div role="tabpanel" id={`${ids}-panel-separate`} aria-labelledby={`${ids}-tab-separate`} className="flex flex-col gap-3">
                  <p className="text-sm text-muted-foreground">{t("separate.hint")}</p>
                  {sharedLessons.length > 0 && (
                    <fieldset className="flex flex-col gap-2" data-testid="makeup-shared">
                      <legend className="text-sm font-medium">{t("separate.sharedLegend")}</legend>
                      <p className="text-xs text-muted-foreground">{t("separate.sharedHint")}</p>
                      <ul className="flex max-h-[30dvh] flex-col gap-2 overflow-y-auto">
                        {sharedLessons.map((x) => {
                          const id = `${ids}-shared-${x.roomBookingId}`;
                          const range = `${toLocal(new Date(x.startsAt), timeZone).time}–${toLocal(new Date(x.endsAt), timeZone).time}`;
                          return (
                            <li key={x.roomBookingId}>
                              <label
                                htmlFor={id}
                                className={cn("flex min-h-touch cursor-pointer items-start gap-3 rounded-md border p-3 text-sm md:min-h-0", sharedId === x.roomBookingId && "border-primary bg-primary/5")}
                                data-testid="makeup-shared-lesson"
                                data-booking-id={x.roomBookingId}
                              >
                                <input
                                  id={id}
                                  type="radio"
                                  name={`${ids}-shared`}
                                  className="mt-1 size-4"
                                  checked={sharedId === x.roomBookingId}
                                  onChange={() => {
                                    setSharedId(x.roomBookingId);
                                    reset();
                                  }}
                                />
                                <span className="flex min-w-0 flex-col gap-0.5">
                                  <span className="font-medium tabular-nums">{t("separate.sharedWhen", { date: formatDate(x.day), time: range })}</span>
                                  <span className="text-muted-foreground">{[t("sessions.room", { room: x.roomName }), x.teacherName ? t("sessions.teacher", { name: x.teacherName }) : null].filter(Boolean).join(" · ")}</span>
                                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground" data-testid="makeup-shared-course">
                                    {x.courseName && <span>{t("separate.sharedCourse", { course: x.courseName })}</span>}
                                    {x.level && <span>{t("separate.sharedLevel", { level: x.level })}</span>}
                                    <Badge variant={x.sameCourse ? "success" : "warning"} data-testid="makeup-shared-same">
                                      {t(x.sameCourse ? "separate.sharedSameCourse" : "separate.sharedOtherCourse")}
                                    </Badge>
                                  </span>
                                  <span className="tabular-nums text-muted-foreground" data-testid="makeup-shared-seats">
                                    {t("separate.sharedSeats", { left: x.capacity - x.taken, taken: x.taken, capacity: x.capacity })}
                                  </span>
                                </span>
                              </label>
                            </li>
                          );
                        })}
                        <li>
                          <label
                            htmlFor={`${ids}-shared-new`}
                            className={cn("flex min-h-touch cursor-pointer items-center gap-3 rounded-md border p-3 text-sm md:min-h-0", sharedId === "" && "border-primary bg-primary/5")}
                          >
                            <input
                              id={`${ids}-shared-new`}
                              type="radio"
                              name={`${ids}-shared`}
                              className="size-4"
                              checked={sharedId === ""}
                              onChange={() => {
                                setSharedId("");
                                reset();
                              }}
                              data-testid="makeup-shared-new"
                            />
                            <span className="font-medium">{t("separate.sharedNew")}</span>
                          </label>
                        </li>
                      </ul>
                    </fieldset>
                  )}
                  {!sharedId && (
                  <>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${ids}-date`}>{t("separate.date")}</Label>
                      <DateInput id={`${ids}-date`} min={today} value={date} onValueChange={(v) => setDate(v)} data-testid="makeup-date" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${ids}-time`}>{t("separate.time")}</Label>
                      <TimeInput id={`${ids}-time`} value={time} onValueChange={(v) => setTime(v)} data-testid="makeup-time" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${ids}-minutes`}>{t("separate.minutes")}</Label>
                      <Input
                        id={`${ids}-minutes`}
                        type="number"
                        inputMode="numeric"
                        min={SEPARATE_MIN_MINUTES}
                        max={SEPARATE_MAX_MINUTES}
                        value={minutes}
                        aria-invalid={minutes !== "" && !lengthOk ? true : undefined}
                        onChange={(e) => setMinutes(e.target.value)}
                        data-testid="makeup-minutes"
                      />
                    </div>
                  </div>
                  {minutes !== "" && !lengthOk && <p className="text-sm text-destructive">{t("separate.lengthError", { min: SEPARATE_MIN_MINUTES, max: SEPARATE_MAX_MINUTES })}</p>}
                  {!startKey && <p className="text-sm text-muted-foreground">{t("separate.pickTime")}</p>}
                  {separate && "error" in separate && (
                    <p className="text-sm text-destructive" role="alert">
                      {separate.error.code === "validation.invalid" ? t("separate.timeError") : t("loadError")}
                    </p>
                  )}
                  {separate && "rooms" in separate && (
                    <>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${ids}-room`}>{t("separate.room")}</Label>
                        {separate.rooms.length === 0 ? (
                          <p className="text-sm text-muted-foreground" data-testid="makeup-no-rooms">
                            {t("separate.noRooms")}
                          </p>
                        ) : (
                          <select id={`${ids}-room`} className={nativeSelect} value={roomId} onChange={(e) => setRoomId(e.target.value)} data-testid="makeup-room">
                            <option value="">{t("separate.pickRoom")}</option>
                            {separate.rooms.map((r) => (
                              <option key={r.id} value={r.id}>
                                {t("separate.roomOption", { name: r.name, capacity: r.capacity })}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${ids}-teacher`}>{t("separate.teacher")}</Label>
                        <select id={`${ids}-teacher`} className={nativeSelect} value={teacherId} onChange={(e) => setTeacherId(e.target.value)} data-testid="makeup-teacher">
                          <option value="">{t("separate.pickTeacher")}</option>
                          {separate.teachers.map((x) => (
                            <option key={x.id} value={x.id}>
                              {[x.name, x.busy ? t("separate.busy") : null, x.unavailable ? t("separate.unavailable") : null, x.teachesLevel ? t("separate.teachesLevel") : null]
                                .filter(Boolean)
                                .join(" · ")}
                            </option>
                          ))}
                        </select>
                        {teacher && (teacher.busy || teacher.unavailable) && (
                          <p className="text-sm text-warning-foreground" role="status" data-testid="makeup-teacher-warning">
                            {teacher.busy ? t("separate.busyWarning") : t("separate.unavailableWarning")}
                          </p>
                        )}
                      </div>
                    </>
                  )}
                  </>
                  )}
                  {error?.fields?.separate && <p className="text-sm text-destructive">{t("separate.incomplete")}</p>}
                </div>
              )}

              {clash && (
                <ClashPanel
                  report={clash}
                  checking={false}
                  reason={clashReason}
                  onReason={(r) => {
                    setClashReason(r);
                    setClashReasonMissing(false);
                  }}
                  reasonError={clashReasonMissing}
                />
              )}

              {tab === "session" ? (
                <div className="flex flex-col gap-1.5">
                  <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={send && consentGranted}
                      disabled={!consentGranted}
                      onChange={(e) => setSend(e.target.checked)}
                      data-testid="makeup-send"
                    />
                    {t("sendConfirmation")}
                  </label>
                  {!consentGranted && (
                    <p className="text-xs text-muted-foreground" data-testid="makeup-no-consent">
                      {t("noConsent")}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("separate.noMessage")}</p>
              )}
            </>
          )}
          {generalError && (
            <p className="text-sm text-destructive" role="alert" data-testid="makeup-error">
              {errorText(generalError)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
              {t("close")}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={!canSubmit} data-testid="makeup-submit">
              {pending ? t("saving") : mode === "move" ? t("submitMove") : t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
