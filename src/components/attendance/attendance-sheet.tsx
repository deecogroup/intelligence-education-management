"use client";

import { CheckCheckIcon, MessageSquarePlusIcon, RotateCwIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { AttendanceSaved, AttendanceSheet } from "@/features/attendance/service";
import {
  ATTENDANCE_STATUSES,
  changedStoredIds,
  CORRECTION_REASONS,
  markAllPresent,
  MAX_ATTENDANCE_NOTE,
  normalizeNote,
  unmarkedIds,
  type AttendanceStatus,
  type SheetMark,
} from "@/features/attendance/sheet";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { saveAttendanceAction } from "./actions";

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

// Attendance sheet (issue #41). Editable (AC1-AC3, AC5, AC8, AC9): one card per student with
// four status buttons (at least 44 px below md) and an optional note; "mark all present" for the
// unmarked; saving is blocked while anyone is unmarked (they are highlighted); after the
// teacher's window, a manager's change of a saved mark asks for a reason first; a failed save
// keeps every mark on screen and offers a retry. The save bar sticks to the bottom (above the
// teacher shell's bottom navigation). Read-only (AC7): the saved marks, with why it is read-only.
// No tuition here.
export function AttendanceSheetView({ sheet, aboveBottomNav = false }: { sheet: AttendanceSheet; aboveBottomNav?: boolean }) {
  return sheet.canSave ? <EditableSheet sheet={sheet} aboveBottomNav={aboveBottomNav} /> : <ReadOnlySheet sheet={sheet} />;
}

function useErrorMessage() {
  const te = useTranslations("errors");
  return (error: AppError) => te(error.code as never, (error.meta ?? {}) as never);
}

function EditableSheet({ sheet, aboveBottomNav }: { sheet: AttendanceSheet; aboveBottomNav: boolean }) {
  const t = useTranslations("attendance");
  const errorMessage = useErrorMessage();
  const router = useRouter();
  const ids = useId();
  const order = useMemo(() => sheet.rows.map((r) => r.studentId), [sheet.rows]);
  const names = useMemo(() => new Map(sheet.rows.map((r) => [r.studentId, r.fullName])), [sheet.rows]);
  const [stored, setStored] = useState<Map<string, Stored>>(
    () => new Map(sheet.rows.flatMap((r) => (r.status && r.version ? [[r.studentId, { status: r.status, note: r.note, version: r.version }] as const] : []))),
  );
  const [marks, setMarks] = useState<Map<string, SheetMark>>(() => new Map(sheet.rows.map((r) => [r.studentId, { status: r.status, note: r.note ?? "" }])));
  const [notesOpen, setNotesOpen] = useState<Set<string>>(() => new Set(sheet.rows.filter((r) => r.note).map((r) => r.studentId)));
  const [showUnmarked, setShowUnmarked] = useState(false);
  const [error, setError] = useState<{ error: AppError; retry: boolean } | null>(null);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLOListElement>(null);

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
    setError(null);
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

  function send(reasonCode: OverrideReasonCode | null) {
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
        setError({ error: { code: "internal" }, retry: true });
        return;
      }
      if (!result.ok) {
        const retry = result.error.code === "internal";
        setError({ error: result.error, retry });
        if (result.error.code === "attendance.incomplete") setShowUnmarked(true);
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
          {t("afterWindow", { time: sheet.window.lastEditAt ?? "" })}
        </p>
      )}
      {awaitingTaught && (
        <p className="rounded-md bg-muted p-3 text-sm" role="status" data-testid="attendance-not-taught">
          {startsLater ? t("notTaughtYet", { time: sheet.session.startTime }) : t("pendingTaught")}
        </p>
      )}
      {sheet.rows.length === 0 ? (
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
                setError(null);
              }}
              data-testid="attendance-mark-all"
            >
              <CheckCheckIcon aria-hidden />
              {t("markAllPresent")}
            </Button>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">{t("markAllHint")}</p>
          <ol ref={listRef} className="flex flex-col gap-3" aria-label={t("listLabel")}>
            {sheet.rows.map((r, i) => {
              const m = marks.get(r.studentId)!;
              const missing = showUnmarked && unmarkedSet.has(r.studentId);
              const noteOpen = notesOpen.has(r.studentId);
              const noteId = `${ids}-note-${i}`;
              return (
                <li
                  key={r.studentId}
                  data-student-id={r.studentId}
                  data-status={m.status ?? "unmarked"}
                  data-unmarked={missing ? "true" : undefined}
                  className={cn(
                    "flex flex-col gap-2 rounded-lg border bg-card p-3 md:grid md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-x-4",
                    missing && "border-2 border-destructive bg-destructive/5",
                  )}
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium break-words" id={`${ids}-name-${i}`}>
                        {r.fullName}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">{r.studentCode}</span>
                      {missing && <span className="text-xs font-medium text-destructive">{t("unmarkedRow")}</span>}
                    </span>
                  </div>
                  <div role="radiogroup" aria-labelledby={`${ids}-name-${i}`} aria-required className="grid grid-cols-4 gap-1.5 md:w-[34rem]">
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
                            "flex min-h-touch items-center justify-center rounded-md border px-1 py-1 text-center text-xs leading-tight font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:min-h-10 md:text-sm",
                            on ? SELECTED[status] : "border-input bg-background hover:bg-accent",
                          )}
                        >
                          {t(`status.${status}`)}
                        </button>
                      );
                    })}
                  </div>
                  <div className="md:col-span-2">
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
            <p>{error.retry ? t("saveFailed") : errorMessage(error.error)}</p>
            {error.retry && (
              <Button type="button" variant="outline" className="h-touch self-start md:h-10" onClick={submit} disabled={pending} data-testid="attendance-retry">
                <RotateCwIcon aria-hidden />
                {t("retry")}
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1 md:flex-row md:items-center md:gap-4">
          <Button type="button" size="lg" className="w-full md:h-10 md:w-auto md:text-sm" onClick={submit} disabled={pending || order.length === 0} data-testid="attendance-save">
            {pending ? t("saving") : t("save")}
          </Button>
          {sheet.lastSavedAt && <p className="text-xs text-muted-foreground">{t("lastSaved", { time: sheet.lastSavedAt })}</p>}
        </div>
      </div>

      <ReasonDialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        pending={pending}
        changes={changed.map((id) => ({ id, name: names.get(id) ?? "", from: stored.get(id)!.status, to: marks.get(id)!.status! }))}
        error={error && !error.retry ? errorMessage(error.error) : null}
        onConfirm={(code) => send(code)}
      />
    </div>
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
  error: string | null;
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
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {error}
            </p>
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

function ReadOnlySheet({ sheet }: { sheet: AttendanceSheet }) {
  const t = useTranslations("attendance");
  const reason = sheet.readOnlyReason;
  const anyRecorded = sheet.rows.some((r) => r.status);
  const note =
    reason === "closed"
      ? anyRecorded
        ? t("readOnly.closed", { time: sheet.window.lastEditAt ?? "" })
        : t("readOnly.closedEmpty", { time: sheet.window.lastEditAt ?? "" })
      : reason === "role"
        ? t("readOnly.role")
        : reason === "replaced"
          ? t("readOnly.replaced")
          : reason === "cancelled"
            ? t("readOnly.cancelled")
            : reason === "not_open"
              ? t("readOnly.notOpen", { time: sheet.window.opensAt ?? "" })
              : null;
  const counts = Object.fromEntries(ATTENDANCE_STATUSES.map((s) => [s, sheet.rows.filter((r) => r.status === s).length]));
  return (
    <div className="flex flex-col gap-4" data-testid="attendance-read-only">
      {note && (
        <p className="rounded-md bg-muted p-3 text-sm" role="status" data-testid="attendance-read-only-note">
          {note}
        </p>
      )}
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
                <TableHead>{t("table.note")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sheet.rows.map((r, i) => (
                <TableRow key={r.studentId} data-student-id={r.studentId} data-status={r.status ?? "unmarked"}>
                  <TableCell className="text-right tabular-nums">{i + 1}</TableCell>
                  <TableCell className="font-medium">{r.fullName}</TableCell>
                  <TableCell className="tabular-nums">{r.studentCode}</TableCell>
                  <TableCell>{r.status ? <Badge variant={BADGE[r.status]}>{t(`status.${r.status}`)}</Badge> : <span className="text-muted-foreground">{t("notRecorded")}</span>}</TableCell>
                  <TableCell className="break-words whitespace-normal">{r.note ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <ol className="flex flex-col divide-y rounded-lg border md:hidden">
            {sheet.rows.map((r) => (
              <li key={r.studentId} className="flex flex-col gap-1 p-3 text-sm" data-student-card={r.studentId}>
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 font-medium break-words">{r.fullName}</span>
                  {r.status ? <Badge variant={BADGE[r.status]}>{t(`status.${r.status}`)}</Badge> : <span className="text-muted-foreground">{t("notRecorded")}</span>}
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">{r.studentCode}</span>
                {r.note && <span className="break-words text-muted-foreground">{r.note}</span>}
              </li>
            ))}
          </ol>
          {sheet.lastSavedAt && <p className="text-xs text-muted-foreground">{t("lastSaved", { time: sheet.lastSavedAt })}</p>}
        </>
      )}
    </div>
  );
}
