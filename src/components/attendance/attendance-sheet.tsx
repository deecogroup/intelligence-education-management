"use client";

import { CheckCheckIcon, CircleHelpIcon, MessageSquarePlusIcon, RotateCwIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import { MakeupTag } from "@/components/makeup-tag";
import { TrialTag } from "@/components/trial-tag";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { SheetExtras } from "@/features/student-fields/types";
import type { AttendanceSaved, AttendanceSheet, LocalMoment } from "@/features/attendance/service";
import {
  ATTENDANCE_STATUSES,
  changedStoredIds,
  CORRECTION_REASONS,
  markAllPresent,
  MAX_ATTENDANCE_NOTE,
  mergeBaseline,
  mergeReloaded,
  normalizeNote,
  storedFromRows,
  unmarkedIds,
  type AttendanceStatus,
  type SheetMark,
} from "@/features/attendance/sheet";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { reloadAttendanceAction, saveAttendanceAction } from "./actions";

/** Selected look per status (by meaning: present ok, absent destructive, late and excused warnings). */
const SELECTED: Record<AttendanceStatus, string> = {
  present: "border-success bg-success text-success-foreground",
  absent: "border-destructive bg-destructive text-destructive-foreground",
  late: "border-warning bg-warning text-warning-foreground",
  excused: "border-primary bg-primary text-primary-foreground",
};
const BADGE: Record<AttendanceStatus, "success" | "destructive" | "warning" | "default"> = {
  present: "success",
  absent: "destructive",
  late: "warning",
  excused: "default",
};

type Stored = { status: AttendanceStatus; note: string | null; version: number };

/**
 * What the save bar says after a refused save: `retry` (no answer: the save button retries),
 * `message` (an error to fix on screen), `reload` (the sheet changed under the user: "Tải lại"
 * re-reads it and keeps their changes), `refresh` (the sheet is no longer editable for them:
 * "Tải lại" shows it as it is now).
 */
type SaveError =
  | { kind: "retry" }
  | { kind: "message"; error: AppError }
  | { kind: "reloaded" }
  | { kind: "reload" }
  | { kind: "refresh"; error: AppError };

/** "lúc {time} ngày {date}" values of a moment (empty without one). */
const at = (m: LocalMoment | null) => ({ time: m?.time ?? "", date: m?.date ?? "" });

// Attendance sheet (issue #41). Editable (AC1-AC3, AC5, AC8, AC9): one card per student with
// four status buttons (at least 44 px below md) and an optional note; "mark all present" for the
// unmarked; saving is blocked while anyone is unmarked (they are highlighted); after the
// teacher's window, a manager's change of a saved mark asks for a reason first; a failed save
// keeps every mark on screen and the save button retries; a save refused because someone else
// saved, or the roster changed, meanwhile re-reads the sheet and keeps the user's changes
// (mergeReloaded). The save bar sticks to the bottom (above the
// teacher shell's bottom navigation). Read-only (AC7): the saved marks, with why it is read-only.
// No tuition here.
export function AttendanceSheetView({ sheet, aboveBottomNav = false, extras = null }: { sheet: AttendanceSheet; aboveBottomNav?: boolean; extras?: SheetExtras | null }) {
  return sheet.canSave ? <EditableSheet sheet={sheet} aboveBottomNav={aboveBottomNav} extras={extras} /> : <ReadOnlySheet sheet={sheet} extras={extras} />;
}

/** The center's own student fields (#172) a student has a value for, as "Label: value" lines; only fields the reader may see are in `extras`. */
function ExtraList({ extras, studentId, className }: { extras: SheetExtras | null; studentId: string; className?: string }) {
  const t = useTranslations("attendance.extra");
  if (!extras) return null;
  const items = extras.columns.map((c) => ({ id: c.id, label: c.label, value: extras.values[studentId]?.[c.id] ?? "" })).filter((x) => x.value !== "");
  if (items.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-3 gap-y-0.5 text-sm sm:text-xs", className)} aria-label={t("label")} data-testid="attendance-extra">
      {items.map((x) => (
        <li key={x.id} className="break-words">
          <span className="text-muted-foreground">{x.label}:</span> {x.value}
        </li>
      ))}
    </ul>
  );
}

/** "Báo vắng chưa rõ" (#134): text and icon, not color alone. It marks nothing. */
function UnclearTag({ className }: { className?: string }) {
  const t = useTranslations("attendance");
  return (
    <Badge variant="warning" className={cn("gap-1", className)} data-testid="attendance-unclear">
      <CircleHelpIcon aria-hidden className="size-3" />
      {t("unclearAbsence")}
    </Badge>
  );
}

/** The queue link for those who may work it, and with `names` the flagged students (a read-only sheet may list no rows). */
function UnclearNotice({ sheet, names = false }: { sheet: AttendanceSheet; names?: boolean }) {
  const t = useTranslations("attendance");
  const flagged = sheet.rows.filter((r) => r.unclearAbsence);
  if (flagged.length === 0 || (!names && !sheet.canReviewAbsences)) return null;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="attendance-unclear-notice">
      {names && (
        <ul className="flex flex-col gap-1">
          {flagged.map((r) => (
            <li key={r.studentId} className="flex flex-wrap items-center gap-2">
              <span className="font-medium break-words">{r.fullName}</span>
              <UnclearTag />
            </li>
          ))}
        </ul>
      )}
      {sheet.canReviewAbsences && (
        <Link href="/staff/absences/review" className="inline-flex min-h-touch items-center self-start font-medium underline underline-offset-4 md:min-h-0">
          {t("openReview")}
        </Link>
      )}
    </div>
  );
}

function useErrorMessage() {
  const te = useTranslations("errors");
  return (error: AppError) => te(error.code as never, (error.meta ?? {}) as never);
}

function EditableSheet({ sheet, aboveBottomNav, extras }: { sheet: AttendanceSheet; aboveBottomNav: boolean; extras: SheetExtras | null }) {
  const t = useTranslations("attendance");
  const errorMessage = useErrorMessage();
  const router = useRouter();
  const ids = useId();
  // The roster as last read (the page's, or a reload's after the roster changed).
  const [rows, setRows] = useState(sheet.rows);
  const order = useMemo(() => rows.map((r) => r.studentId), [rows]);
  const names = useMemo(() => new Map(rows.map((r) => [r.studentId, r.fullName])), [rows]);
  const [stored, setStored] = useState<Map<string, Stored>>(() => storedFromRows(sheet.rows));
  const [marks, setMarks] = useState<Map<string, SheetMark>>(() => new Map(sheet.rows.map((r) => [r.studentId, { status: r.status, note: r.note ?? "" }])));
  const [notesOpen, setNotesOpen] = useState<Set<string>>(() => new Set(sheet.rows.filter((r) => r.note).map((r) => r.studentId)));
  const [showUnmarked, setShowUnmarked] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLOListElement>(null);

  // The student whose make-up place blocked the save (#422 item 6): the row is marked and the message names them.
  const blockedId = error?.kind === "message" && error.error.code === "attendance.makeup_moved" ? (Object.keys(error.error.fields ?? {})[0] ?? null) : null;
  const blockedName = blockedId ? (names.get(blockedId) ?? null) : null;
  const errorText = (e: AppError) => (blockedName && e.code === "attendance.makeup_moved" ? <MakeupMovedMessage name={blockedName} /> : errorMessage(e));

  const unmarked = unmarkedIds(order, marks);
  const unmarkedSet = new Set(unmarked);
  const changed = changedStoredIds(order, marks, stored);
  const markedCount = order.length - unmarked.length;
  const recorded = stored.size > 0;

  function update(studentId: string, patch: Partial<SheetMark>) {
    setMarks((prev) => {
      const next = new Map(prev);
      const m = next.get(studentId) ?? { status: null, note: "" };
      next.set(studentId, { ...m, ...patch });
      return next;
    });
    clearError();
  }

  /** Editing clears an error, except one that needs "Tải lại" first. */
  function clearError() {
    setError((e) => (e && (e.kind === "reload" || e.kind === "refresh") ? e : null));
  }

  function submit() {
    setError(null);
    if (unmarked.length > 0) {
      setShowUnmarked(true);
      // Bring the first unmarked student into view (AC2).
      listRef.current?.querySelector<HTMLElement>(`[data-student-id="${unmarked[0]}"] [role="radio"]`)?.focus();
      return;
    }
    setShowUnmarked(false);
    if (sheet.correctionNeedsReason && changed.length > 0) return setReasonOpen(true);
    send(null);
  }

  /**
   * Re-reads the sheet after a refused save: new versions and roster, the user's changes kept.
   * False when it could not be read (the user can press "Tải lại" again).
   */
  async function reload(baseline: ReadonlyMap<string, Pick<Stored, "status" | "note">>): Promise<boolean> {
    let res: Result<AttendanceSheet>;
    try {
      res = await reloadAttendanceAction(sheet.session.id);
    } catch {
      return false;
    }
    if (!res.ok) return false;
    const fresh = res.data;
    if (!fresh.canSave) {
      // The window closed or the session changed meanwhile: show it as it is now (read-only).
      router.refresh();
      return true;
    }
    setMarks((prev) => mergeReloaded(prev, baseline, fresh.rows));
    setStored(storedFromRows(fresh.rows));
    setRows(fresh.rows);
    setNotesOpen((prev) => new Set([...prev, ...fresh.rows.filter((r) => r.note).map((r) => r.studentId)]));
    router.refresh();
    return true;
  }

  function reloadNow() {
    startTransition(async () => {
      if (await reload(mergeBaseline(rows, stored))) {
        setError(null);
        setShowUnmarked(true);
      }
    });
  }

  function send(reasonCode: OverrideReasonCode | null) {
    // A toast of an earlier save must not sit next to this save's error.
    toast.dismiss();
    startTransition(async () => {
      let result: Result<AttendanceSaved>;
      try {
        result = await saveAttendanceAction({
          sessionId: sheet.session.id,
          marks: order.map((id) => {
            const m = marks.get(id)!;
            return { studentId: id, status: m.status!, note: normalizeNote(m.note), version: stored.get(id)?.version ?? null };
          }),
          reasonCode,
        });
      } catch {
        // Weak connection (AC8): nothing reached the server or the answer was lost; the marks
        // stay on screen and a repeated save writes nothing twice.
        setError({ kind: "retry" });
        return;
      }
      if (!result.ok) {
        const code = result.error.code;
        if (code === "internal") return setError({ kind: "retry" });
        if (code === "conflict.stale") {
          // Someone else saved meanwhile: take their marks and the new versions, keep ours.
          setReasonOpen(false);
          return setError((await reload(mergeBaseline(rows, stored))) ? { kind: "reloaded" } : { kind: "reload" });
        }
        // Every student on screen is marked yet the server misses some: the roster grew.
        if (code === "attendance.roster_changed" || (code === "attendance.incomplete" && unmarked.length === 0)) {
          setReasonOpen(false);
          return setError({ kind: "reload" });
        }
        if (code === "attendance.closed" || code === "attendance.session_cancelled") {
          setReasonOpen(false);
          return setError({ kind: "refresh", error: result.error });
        }
        setError({ kind: "message", error: result.error });
        if (code === "attendance.incomplete") setShowUnmarked(true);
        return;
      }
      setReasonOpen(false);
      setStored(new Map(result.data.rows.map((r) => [r.studentId, { status: r.status, note: r.note, version: r.version }])));
      toast.success(t("saved"));
      router.refresh();
    });
  }

  const startsLater = !sheet.session.started;
  const awaitingTaught = recorded && sheet.session.status !== "taught" && sheet.session.status !== "cancelled";

  return (
    <div className="flex flex-col gap-4" data-testid="attendance-sheet">
      {sheet.correctionNeedsReason && (
        <p className="rounded-md border border-warning bg-warning/10 p-3 text-sm" role="status" data-testid="attendance-after-window">
          {t("afterWindow", at(sheet.window.lastEditAt))}
        </p>
      )}
      <UnclearNotice sheet={{ ...sheet, rows }} />
      {awaitingTaught && (
        <p className="rounded-md bg-muted p-3 text-sm" role="status" data-testid="attendance-not-taught">
          {startsLater ? t("notTaughtYet", { time: sheet.session.startTime }) : t("pendingTaught")}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("rosterEmpty")}</p>
      ) : (
        <>
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <p className="text-sm tabular-nums" aria-live="polite" data-testid="attendance-progress">
              {t("progress", { marked: markedCount, total: order.length })}
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-touch md:h-10"
              disabled={unmarked.length === 0 || pending}
              onClick={() => {
                setMarks((prev) => markAllPresent(order, prev));
                setShowUnmarked(false);
                clearError();
              }}
              data-testid="attendance-mark-all"
            >
              <CheckCheckIcon aria-hidden />
              {t("markAllPresent")}
            </Button>
          </div>
          {unmarked.length > 0 && <p className="-mt-2 text-xs text-muted-foreground">{t("markAllHint")}</p>}
          <ol ref={listRef} className="flex flex-col gap-3" aria-label={t("listLabel")}>
            {rows.map((r, i) => {
              const m = marks.get(r.studentId) ?? { status: null, note: "" };
              const missing = showUnmarked && unmarkedSet.has(r.studentId);
              const blocked = blockedId === r.studentId;
              const noteOpen = notesOpen.has(r.studentId);
              const noteId = `${ids}-note-${i}`;
              return (
                <li
                  key={r.studentId}
                  data-student-id={r.studentId}
                  data-status={m.status ?? "unmarked"}
                  data-unmarked={missing ? "true" : undefined}
                  data-makeup-blocked={blocked ? "true" : undefined}
                  className={cn(
                    "flex flex-col gap-2 rounded-lg border bg-card p-3",
                    (missing || blocked) && "border-2 border-destructive bg-destructive/5",
                  )}
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium break-words" id={`${ids}-name-${i}`} data-testid="attendance-student-name">
                        {r.fullName}
                        {r.tag === "trial" && <TrialTag className="ml-2 align-middle" />}
                        {r.tag === "makeup" && <MakeupTag className="ml-2 align-middle" />}
                        {r.announced && (
                          <Badge variant="outline" className="ml-2 align-middle" data-testid="attendance-announced">
                            {t("announcedAbsence")}
                          </Badge>
                        )}
                        {r.unclearAbsence && <UnclearTag className="ml-2 align-middle" />}
                      </span>
                      <span className="text-xs max-sm:text-sm text-muted-foreground tabular-nums">{r.studentCode}</span>
                      <ExtraList extras={extras} studentId={r.studentId} className="mt-0.5" />
                      {missing && <span className="text-xs max-sm:text-sm font-medium text-destructive">{t("unmarkedRow")}</span>}
                      {blocked && (
                        <span className="text-xs max-sm:text-sm font-medium text-destructive" data-testid="attendance-makeup-blocked-row">
                          {t("makeupMoved.row")}
                        </span>
                      )}
                    </span>
                  </div>
                  <div role="radiogroup" aria-labelledby={`${ids}-name-${i}`} aria-required className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-1.5 md:max-w-xl">
                    {ATTENDANCE_STATUSES.map((status) => {
                      const on = m.status === status;
                      return (
                        <button
                          key={status}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          tabIndex={on || (!m.status && status === "present") ? 0 : -1}
                          onClick={() => update(r.studentId, { status })}
                          onKeyDown={(e) => {
                            const k = ATTENDANCE_STATUSES.indexOf(status);
                            const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
                            if (!step) return;
                            e.preventDefault();
                            const nextStatus = ATTENDANCE_STATUSES[(k + step + ATTENDANCE_STATUSES.length) % ATTENDANCE_STATUSES.length];
                            update(r.studentId, { status: nextStatus });
                            const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
                            buttons?.[ATTENDANCE_STATUSES.indexOf(nextStatus)]?.focus();
                          }}
                          data-status-button={status}
                          className={cn(
                            "flex min-h-touch items-center justify-center rounded-md border px-2 md:px-1 py-1 text-center text-sm leading-tight font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:text-sm",
                            on ? SELECTED[status] : "border-input bg-background hover:bg-accent",
                          )}
                        >
                          {t(`status.${status}`)}
                        </button>
                      );
                    })}
                  </div>
                  <div>
                    {noteOpen ? (
                      <div className="flex flex-col gap-1">
                        <Label htmlFor={noteId} className="text-xs text-muted-foreground">
                          {t("noteLabel", { name: r.fullName })}
                        </Label>
                        <Input
                          id={noteId}
                          value={m.note}
                          maxLength={MAX_ATTENDANCE_NOTE}
                          placeholder={t("notePlaceholder")}
                          className="h-touch md:h-10"
                          onChange={(e) => update(r.studentId, { note: e.target.value })}
                        />
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-touch px-2 text-muted-foreground md:h-9"
                        aria-label={t("addNoteFor", { name: r.fullName })}
                        onClick={() => setNotesOpen((prev) => new Set(prev).add(r.studentId))}
                      >
                        <MessageSquarePlusIcon aria-hidden />
                        {t("addNote")}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      <div
        className={cn(
          "sticky z-30 -mx-4 flex flex-col gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur md:static md:mx-0 md:border-t-0 md:bg-transparent md:px-0 md:py-0",
          aboveBottomNav ? "bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))]" : "bottom-0",
        )}
        data-testid="attendance-save-bar"
      >
        {showUnmarked && unmarked.length > 0 && (
          <p role="alert" className="text-sm font-medium text-destructive" data-testid="attendance-unmarked">
            {t("unmarked", { count: unmarked.length })}
          </p>
        )}
        {error && (
          <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="attendance-error">
            <div>
              {error.kind === "retry"
                ? t("saveFailed")
                : error.kind === "reloaded"
                  ? t("staleReloaded")
                  : error.kind === "reload"
                    ? t("rosterChanged")
                    : errorText(error.error)}
            </div>
            {(error.kind === "reload" || error.kind === "refresh") && (
              <Button
                type="button"
                variant="outline"
                className="h-touch self-start md:h-10"
                onClick={error.kind === "reload" ? reloadNow : () => router.refresh()}
                disabled={pending}
                data-testid="attendance-reload"
              >
                <RotateCwIcon aria-hidden />
                {t("reload")}
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1 md:flex-row md:items-center md:gap-4">
          <Button
            type="button"
            size="lg"
            className="w-full md:h-10 md:w-auto md:text-sm"
            onClick={submit}
            disabled={pending || order.length === 0 || error?.kind === "reload" || error?.kind === "refresh"}
            data-testid="attendance-save"
          >
            {pending ? t("saving") : error?.kind === "retry" ? t("retry") : t("save")}
          </Button>
          {sheet.lastSavedAt && <p className="text-xs max-sm:text-sm text-muted-foreground">{t("lastSaved", at(sheet.lastSavedAt))}</p>}
        </div>
      </div>

      <ReasonDialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        pending={pending}
        changes={changed.map((id) => ({ id, name: names.get(id) ?? "", from: stored.get(id)!.status, to: marks.get(id)!.status! }))}
        error={error?.kind === "message" ? errorText(error.error) : null}
        onConfirm={(code) => send(code)}
      />
    </div>
  );
}

/** The refusal naming the student whose make-up was booked into another lesson (#422 item 6). Text only. */
function MakeupMovedMessage({ name }: { name: string }) {
  const t = useTranslations("attendance.makeupMoved");
  return (
    <span className="flex flex-col gap-2" data-testid="attendance-makeup-moved">
      <strong>{t("title")}</strong>
      <span>{t("body", { name })}</span>
      <ul className="list-disc pl-5">
        <li>{t("fix1", { name })}</li>
        <li>{t("fix2", { name })}</li>
      </ul>
      <span className="text-xs">{t("taught", { name })}</span>
    </span>
  );
}

function ReasonDialog({
  open,
  onOpenChange,
  pending,
  changes,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  changes: { id: string; name: string; from: AttendanceStatus; to: AttendanceStatus }[];
  error: React.ReactNode;
  onConfirm: (code: OverrideReasonCode) => void;
}) {
  const t = useTranslations("attendance");
  const ids = useId();
  const [reason, setReason] = useState<OverrideReasonCode | "">("");
  const [missing, setMissing] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent data-testid="attendance-reason-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason) return setMissing(true);
            onConfirm(reason);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("reasonDialog.title")}</DialogTitle>
            <DialogDescription>{t("reasonDialog.description", { count: changes.length })}</DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1 text-sm" data-testid="attendance-changes">
            {changes.map((c) => (
              <li key={c.id}>
                {c.from === c.to
                  ? t("reasonDialog.changeNote", { name: c.name })
                  : t("reasonDialog.change", { name: c.name, from: t(`status.${c.from}`), to: t(`status.${c.to}`) })}
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-reason`}>{t("reasonDialog.label")}</Label>
            <Select
              value={reason}
              onValueChange={(v) => {
                setReason(v as OverrideReasonCode);
                setMissing(false);
              }}
            >
              <SelectTrigger
                id={`${ids}-reason`}
                className="h-touch md:h-10 md:w-72"
                aria-invalid={missing ? true : undefined}
                aria-describedby={missing ? `${ids}-reason-error` : undefined}
              >
                <SelectValue placeholder={t("reasonDialog.placeholder")} />
              </SelectTrigger>
              <SelectContent>
                {CORRECTION_REASONS.map((r) => (
                  <SelectItem key={r} value={r}>
                    {t(`reason.${r}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {missing && (
              <p className="text-xs text-destructive" id={`${ids}-reason-error`}>
                {t("reasonDialog.error")}
              </p>
            )}
          </div>
          {error && (
            <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {error}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => onOpenChange(false)} disabled={pending}>
              {t("reasonDialog.cancel")}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={pending}>
              {pending ? t("saving") : t("reasonDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReadOnlySheet({ sheet, extras }: { sheet: AttendanceSheet; extras: SheetExtras | null }) {
  const t = useTranslations("attendance");
  const reason = sheet.readOnlyReason;
  const anyRecorded = sheet.rows.some((r) => r.status);
  const note =
    reason === "closed"
      ? anyRecorded
        ? t("readOnly.closed", at(sheet.window.lastEditAt))
        : t("readOnly.closedEmpty", at(sheet.window.lastEditAt))
      : reason === "role"
        ? t("readOnly.role")
        : reason === "replaced"
          ? t("readOnly.replaced")
          : reason === "cancelled"
            ? t("readOnly.cancelled")
            : reason === "not_open"
              ? t("readOnly.notOpen", at(sheet.window.opensAt))
              : null;
  const counts = Object.fromEntries(ATTENDANCE_STATUSES.map((s) => [s, sheet.rows.filter((r) => r.status === s).length]));
  return (
    <div className="flex flex-col gap-4" data-testid="attendance-read-only">
      {note && (
        <p className="rounded-md bg-muted p-3 text-sm" role="status" data-testid="attendance-read-only-note">
          {note}
        </p>
      )}
      <UnclearNotice sheet={sheet} names />
      {sheet.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("rosterEmpty")}</p>
      ) : !anyRecorded ? (
        <p className="text-sm text-muted-foreground" data-testid="attendance-none">
          {t("noneRecorded")}
        </p>
      ) : (
        <>
          <p className="text-sm tabular-nums" data-testid="attendance-counts">
            {t("counts", counts)}
          </p>
          <Table className="hidden md:table">
            <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12 text-right">{t("table.number")}</TableHead>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead>{t("table.code")}</TableHead>
                <TableHead>{t("table.status")}</TableHead>
                {extras?.columns.map((c) => (
                  <TableHead key={c.id}>{c.label}</TableHead>
                ))}
                {sheet.notesVisible && <TableHead>{t("table.note")}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sheet.rows.map((r, i) => (
                <TableRow key={r.studentId} data-student-id={r.studentId} data-status={r.status ?? "unmarked"}>
                  <TableCell className="text-right tabular-nums">{i + 1}</TableCell>
                  <TableCell className="font-medium">
                    {r.fullName}
                    {r.tag === "trial" && <TrialTag className="ml-2" />}
                    {r.tag === "makeup" && <MakeupTag className="ml-2" />}
                  </TableCell>
                  <TableCell className="tabular-nums">{r.studentCode}</TableCell>
                  <TableCell>{r.status ? <Badge variant={BADGE[r.status]}>{t(`status.${r.status}`)}</Badge> : <span className="text-muted-foreground">{t("notRecorded")}</span>}</TableCell>
                  {extras?.columns.map((c) => (
                    <TableCell key={c.id} className="break-words whitespace-normal" data-testid="attendance-extra-cell">
                      {extras.values[r.studentId]?.[c.id] || <span className="text-muted-foreground">{t("extra.none")}</span>}
                    </TableCell>
                  ))}
                  {sheet.notesVisible && <TableCell className="break-words whitespace-normal">{r.note ?? ""}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <ol className="flex flex-col divide-y rounded-lg border md:hidden">
            {sheet.rows.map((r) => (
              <li key={r.studentId} className="flex flex-col gap-1 p-3 text-sm" data-student-card={r.studentId}>
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 font-medium break-words">
                    {r.fullName}
                    {r.tag === "trial" && <TrialTag className="ml-2 align-middle" />}
                    {r.tag === "makeup" && <MakeupTag className="ml-2 align-middle" />}
                  </span>
                  {r.status ? <Badge variant={BADGE[r.status]}>{t(`status.${r.status}`)}</Badge> : <span className="text-muted-foreground">{t("notRecorded")}</span>}
                </div>
                <span className="text-sm sm:text-xs text-muted-foreground tabular-nums">{r.studentCode}</span>
                <ExtraList extras={extras} studentId={r.studentId} />
                {r.note && <span className="break-words text-muted-foreground">{r.note}</span>}
              </li>
            ))}
          </ol>
          {sheet.lastSavedAt && <p className="text-xs max-sm:text-sm text-muted-foreground">{t("lastSaved", at(sheet.lastSavedAt))}</p>}
        </>
      )}
    </div>
  );
}
