"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ClashPanel, type ClashPanelReport } from "@/app/staff/classes/clash-panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { StaffRole } from "@/db/schema";
import { capacityDecision } from "@/features/classes/roster-rules";
import { toLocal } from "@/features/classes/plan";
import type { TrialSessionOption } from "@/features/classes/trial-places";
import type { ClassClashesDetails, ClashOverrideReasonCode } from "@/features/clashes/types";
import type { TrialBooked } from "@/features/trials/types";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { bookTrialAction, listTrialSessionsAction } from "./actions";

// Book a lead into a trial lesson (issue #154 AC1-AC3): pick a session of the lead's branch with a
// place left (the list is the server's: planned or open classes, scheduled sessions, the next 30
// days), see the student clashes (#100), and say whether the family gets a confirmation. A session
// past the class maximum is offered to the owner and branch managers only, with a reason.

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";
/** Reasons offered for going past the class maximum (codes of OVERRIDE_REASON_CODES). */
const CAPACITY_REASONS: OverrideReasonCode[] = ["family_request", "manager_decision", "other"];

type Load = { items: TrialSessionOption[]; more: boolean } | { error: AppError } | null;

export function BookTrialDialog({
  studentId,
  studentName,
  branchId,
  role,
  consentGranted,
  timeZone,
  size = "default",
}: {
  studentId: string;
  studentName: string;
  branchId: string;
  role: StaffRole;
  /** The student's latest messages consent is granted: a confirmation can be sent. */
  consentGranted: boolean;
  /** The center's time zone, for the local times of the sessions. */
  timeZone: string;
  size?: "sm" | "default";
}) {
  const t = useTranslations("trials.book");
  const te = useTranslations("errors");
  const tw = useTranslations("classes.weekdayShort");
  const tr = useTranslations("classes.roster.reason");
  const ids = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [load, setLoad] = useState<Load>(null);
  const [courseId, setCourseId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [reason, setReason] = useState<OverrideReasonCode | "">("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [send, setSend] = useState(true);
  const [error, setError] = useState<AppError | null>(null);
  const [clash, setClash] = useState<ClashPanelReport | null>(null);
  const [clashReason, setClashReason] = useState<ClashOverrideReasonCode | "">("");
  const [clashReasonMissing, setClashReasonMissing] = useState(false);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setLoad(null);
      setCourseId("");
      setSessionId("");
      setReason("");
      setReasonMissing(false);
      setSend(true);
      setError(null);
      setClash(null);
      setClashReason("");
      setClashReasonMissing(false);
    }
    setOpen(next);
  }

  useEffect(() => {
    if (!open) return;
    let live = true;
    (async () => {
      let result: Result<{ items: TrialSessionOption[]; more: boolean }>;
      try {
        result = await listTrialSessionsAction({ branchId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (live) setLoad(result.ok ? result.data : { error: result.error });
    })();
    return () => {
      live = false;
    };
  }, [open, branchId]);

  const items = useMemo(() => (load && "items" in load ? load.items : []), [load]);
  const courses = useMemo(() => {
    const seen = new Map<string, string>();
    for (const i of items) seen.set(i.courseId, i.courseName);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [items]);
  const shown = courseId ? items.filter((i) => i.courseId === courseId) : items;
  const selected = items.find((i) => i.classSessionId === sessionId) ?? null;
  // The same decision as the server's (roster add rules): the screen explains, the server enforces.
  const decisionOf = (i: TrialSessionOption, hasReason: boolean) =>
    capacityDecision({ current: i.count, adding: 1, maxStudents: i.maxStudents, roomCapacity: i.roomCapacity, role, hasReason });
  const pickable = (i: TrialSessionOption) => decisionOf(i, true).ok;
  const needsReason = selected !== null && decisionOf(selected, false).ok === false && decisionOf(selected, true).ok;

  const when = (i: TrialSessionOption) => {
    const start = toLocal(new Date(i.startsAt), timeZone);
    return t("sessionLine", {
      weekday: tw(String(start.weekday) as never),
      date: formatDate(start.date),
      time: `${start.time}–${toLocal(new Date(i.endsAt), timeZone).time}`,
    });
  };

  function submit() {
    if (inFlight.current) return;
    if (!selected) {
      setError({ code: "validation.invalid", fields: { classSessionId: "validation.invalid" } });
      return;
    }
    if (needsReason && !reason) {
      setReasonMissing(true);
      return;
    }
    const needsClashReason = clash !== null && clash.canOverride && clash.clashes.some((c) => c.severity === "override");
    if (needsClashReason && !clashReason) {
      setClashReasonMissing(true);
      return;
    }
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<TrialBooked>;
      try {
        result = await bookTrialAction({
          studentId,
          classSessionId: selected.classSessionId,
          ...(needsReason && reason ? { reasonCode: reason } : {}),
          ...(needsClashReason && clashReason ? { clashOverride: { reasonCode: clashReason } } : {}),
          sendConfirmation: send,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(t(`booked.${result.data.confirmation}`));
        setOpen(false);
        router.refresh();
        return;
      }
      if (result.error.code === "trials.clashes") {
        const d = result.error.details as ClassClashesDetails | undefined;
        if (d) {
          setClash({ clashes: d.clashes, canOverride: d.canOverride, timeZone: d.timeZone ?? timeZone });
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

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" size={size} className="h-touch md:h-10" onClick={() => openChange(true)} data-testid="book-trial">
        {t("button")}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="book-trial-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description", { name: studentName })}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {courses.length > 1 && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-course`}>{t("course")}</Label>
              <select
                id={`${ids}-course`}
                className={nativeSelect}
                value={courseId}
                onChange={(e) => {
                  setCourseId(e.target.value);
                  setSessionId("");
                }}
                data-testid="trial-course"
              >
                <option value="">{t("allCourses")}</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <fieldset className="flex flex-col gap-2" aria-describedby={error?.fields?.classSessionId ? `${ids}-pick-error` : undefined}>
            <legend className="text-sm font-medium">{t("sessions")}</legend>
            {load === null && (
              <p className="text-sm text-muted-foreground" data-testid="trial-loading">
                {t("loading")}
              </p>
            )}
            {load && "error" in load && (
              <p className="text-sm text-destructive" role="alert">
                {t("loadError")}
              </p>
            )}
            {load && "items" in load && shown.length === 0 && (
              <p className="text-sm text-muted-foreground" data-testid="trial-empty">
                {t("empty")}
              </p>
            )}
            {shown.length > 0 && (
              <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto" data-testid="trial-sessions">
                {shown.map((i) => {
                  const ok = pickable(i);
                  const id = `${ids}-s-${i.classSessionId}`;
                  return (
                    <li key={i.classSessionId}>
                      <label
                        htmlFor={id}
                        className={`flex min-h-touch cursor-pointer items-start gap-3 rounded-md border p-3 text-sm md:min-h-0 ${
                          sessionId === i.classSessionId ? "border-primary bg-primary/5" : ""
                        } ${ok ? "" : "cursor-not-allowed opacity-60"}`}
                        data-testid="trial-session"
                        data-session-id={i.classSessionId}
                        data-class-code={i.classCode}
                      >
                        <input
                          id={id}
                          type="radio"
                          name={`${ids}-session`}
                          className="mt-1 size-4"
                          disabled={!ok}
                          checked={sessionId === i.classSessionId}
                          onChange={() => {
                            setSessionId(i.classSessionId);
                            setReason("");
                            setReasonMissing(false);
                            setClash(null);
                            setClashReason("");
                          }}
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="font-medium break-words">
                            {i.classCode} · {i.className}
                          </span>
                          <span className="tabular-nums">{when(i)}</span>
                          <span className="text-muted-foreground">
                            {[i.courseName, i.roomName ? t("room", { room: i.roomName }) : null, i.teacherName ? t("teacher", { name: i.teacherName }) : null]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <span className={`tabular-nums ${i.full ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                            {t("spots", { count: i.count, limit: i.limit })}
                            {i.full ? ` · ${ok ? t("overMax") : t("full")}` : ""}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {load && "items" in load && load.more && <p className="text-xs text-muted-foreground">{t("more")}</p>}
            {error?.fields?.classSessionId && (
              <p className="text-sm text-destructive" id={`${ids}-pick-error`}>
                {t("pickSession")}
              </p>
            )}
          </fieldset>
          {needsReason && selected && (
            <div className="flex flex-col gap-1.5">
              <p className="text-sm">{t("overMaxHint", { max: selected.maxStudents })}</p>
              <Label htmlFor={`${ids}-reason`}>{t("reason")}</Label>
              <select
                id={`${ids}-reason`}
                className={nativeSelect}
                value={reason}
                aria-invalid={reasonMissing || undefined}
                onChange={(e) => {
                  setReason(e.target.value as OverrideReasonCode | "");
                  setReasonMissing(false);
                }}
                data-testid="trial-over-reason"
              >
                <option value="">{t("reasonPlaceholder")}</option>
                {CAPACITY_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {tr(r)}
                  </option>
                ))}
              </select>
              {reasonMissing && <p className="text-sm text-destructive">{t("reasonError")}</p>}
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
          <div className="flex flex-col gap-1.5">
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-4" checked={send && consentGranted} disabled={!consentGranted} onChange={(e) => setSend(e.target.checked)} data-testid="trial-send" />
              {t("sendConfirmation")}
            </label>
            {!consentGranted && (
              <p className="text-xs text-muted-foreground" data-testid="trial-no-consent">
                {t("noConsent")}
              </p>
            )}
          </div>
          {generalError && (
            <p className="text-sm text-destructive" role="alert" data-testid="book-trial-error">
              {errorText(generalError)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
              {t("cancel")}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={pending || !selected || (clash !== null && !clash.canOverride)} data-testid="book-trial-submit">
              {pending ? t("saving") : t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
