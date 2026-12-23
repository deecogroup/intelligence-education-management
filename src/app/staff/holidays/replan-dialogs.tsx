"use client";

import { SessionGuestsResult } from "@/app/staff/classes/session-guests-panel";
import { AlertTriangleIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toLocal } from "@/features/classes/plan";
import { needsFlag, type ClosureReplanPreview, type ClosureReplanResult, type ClosureRestorePreview, type ClosureRestoreResult } from "@/features/holidays/replan-types";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { confirmClosureReplanAction, confirmClosureRestoreAction, previewClosureReplanAction, previewClosureRestoreAction } from "./actions";

// Closure re-plan dialogs (issue #102, FEATURE_CLOSURE_REPLAN): the impact preview after a closure
// is saved (or from "Dời buổi học" on a closure with sessions still on it) and the restore offer
// after a closure is removed or shortened. Desktop-first; on phones each session is a stacked line.

/** The closure as it was before a change (the restore offer asks about these dates). */
export type RestoreScope = { holidayId: string; branchId: string | null; startDate: string; endDate: string };

function useStamp(timeZone: string) {
  return (iso: string) => {
    const l = toLocal(new Date(iso), timeZone);
    return `${formatDate(l.date)} ${l.time}`;
  };
}

function ErrorBox({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {text}
    </p>
  );
}

function useErrorText() {
  const t = useTranslations("holidays.replan");
  const te = useTranslations("errors");
  return (e: AppError) => (e.code === "internal" ? t("previewError") : te(e.code as never));
}

function Problems({ problems }: { problems: string[] }) {
  const t = useTranslations("holidays.replan.problems");
  if (problems.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1" data-testid="replan-problems">
      {/* A problem that flags the session ("Cần xử lý") stands out; a warning alone (teacher's hours, closed day) is muted. */}
      {problems.map((p) => (
        <Badge key={p} variant={needsFlag([p]) ? "warning" : "outline"} data-flags={needsFlag([p]) ? "true" : undefined}>
          {t(p as never)}
        </Badge>
      ))}
    </span>
  );
}

// -------------------------------------------------------------------------------------------

export function ImpactDialog({ holidayId, onClose }: { holidayId: string; onClose: () => void }) {
  const t = useTranslations("holidays.replan");
  const errorText = useErrorText();
  const [preview, setPreview] = useState<ClosureReplanPreview | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [result, setResult] = useState<ClosureReplanResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await previewClosureReplanAction({ holidayId });
      if (r.ok) setPreview(r.data);
      else setError(r.error);
      return r.ok ? r.data : null;
    } catch {
      setError({ code: "internal" });
      return null;
    }
  }, [holidayId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the preview when the dialog opens
    void load();
  }, [load]);

  const stamp = useStamp(preview?.timeZone ?? "Asia/Ho_Chi_Minh");
  const shown = preview ? preview.classes.reduce((n, c) => n + c.sessions.length, 0) : 0;

  /** Confirms batch after batch (each at most 200 sessions) until none is left on the closure. */
  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const total: ClosureReplanResult = { cancelled: 0, replaced: 0, flagged: 0, noSlot: 0, skipped: [], classes: [], remaining: 0, guests: [] };
    let current: ClosureReplanPreview | null = preview;
    try {
      while (current && current.classes.length > 0) {
        const r = await confirmClosureReplanAction({ holidayId, version: current.holidayVersion, sessionIds: current.classes.flatMap((c) => c.sessions.map((s) => s.id)) });
        if (!r.ok) {
          setError(r.error);
          break;
        }
        total.cancelled += r.data.cancelled;
        total.replaced += r.data.replaced;
        total.flagged += r.data.flagged;
        total.noSlot += r.data.noSlot;
        total.skipped.push(...r.data.skipped);
        total.guests.push(...r.data.guests);
        total.remaining = r.data.remaining;
        // No progress (everything skipped): stop instead of asking again.
        current = r.data.remaining > 0 && r.data.cancelled > 0 ? await load() : null;
      }
      if (total.cancelled > 0 || total.skipped.length > 0) setResult(total);
    } catch {
      setError({ code: "internal" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="replan-dialog">
        <DialogHeader>
          <DialogTitle>{result ? t("doneTitle") : t("previewTitle")}</DialogTitle>
          <DialogDescription>{result ? t("done", { cancelled: result.cancelled, replaced: result.replaced }) : preview ? (preview.classes.length > 0 ? t("summary", { sessions: preview.total, classes: preview.classes.length }) : t("none")) : t("previewLoading")}</DialogDescription>
        </DialogHeader>
        {error && <ErrorBox text={errorText(error)} />}
        {result ? (
          <div className="flex flex-col gap-2 text-sm" data-testid="replan-result">
            {result.noSlot > 0 && <p>{t("doneNoSlot", { count: result.noSlot })}</p>}
            {result.skipped.length > 0 && <p className="text-muted-foreground">{t("doneSkipped", { count: result.skipped.length })}</p>}
            {result.flagged > 0 ? (
              <p className="flex items-start gap-2" data-testid="replan-flagged">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" aria-hidden />
                {t("doneFlagged", { count: result.flagged })}
              </p>
            ) : (
              <p>{t("doneClean")}</p>
            )}
            <SessionGuestsResult guests={result.guests} />
          </div>
        ) : (
          preview &&
          preview.classes.length > 0 && (
            <div className="flex flex-col gap-4">
              {preview.total > shown && <p className="text-sm">{t("moreBatches", { total: preview.total, shown })}</p>}
              <ul className="flex flex-col gap-3" aria-label={t("previewTitle")}>
                {preview.classes.map((c) => (
                  <li key={c.classId} className="flex flex-col gap-2 rounded-md border p-3 text-sm" data-replan-class={c.classCode}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium">
                        {c.classCode} <span className="font-normal text-muted-foreground">{c.className}</span>
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {t("classEnd", {
                          from: c.plannedEndDate.from ? formatDate(c.plannedEndDate.from) : t("classEndEmpty"),
                          to: c.plannedEndDate.to ? formatDate(c.plannedEndDate.to) : t("classEndEmpty"),
                        })}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-2">
                      {c.sessions.map((s) => (
                        <li key={s.id} className="flex flex-col gap-1 border-t pt-2 first:border-t-0 first:pt-0 md:flex-row md:items-center md:gap-3" data-replan-session={s.sequenceNo}>
                          <span className="min-w-16 font-medium">{t("session", { n: s.sequenceNo })}</span>
                          <span className="tabular-nums">
                            {s.replacement ? t("moveTo", { from: stamp(s.startsAt), to: stamp(s.replacement.startsAt) }) : stamp(s.startsAt)}
                          </span>
                          {s.inPast && <Badge variant="outline">{t("past")}</Badge>}
                          {!s.replacement && <span className="text-muted-foreground">{t("noSlot")}</span>}
                          {s.replacement && <Problems problems={s.replacement.problems} />}
                        </li>
                      ))}
                    </ul>
                    {c.kept.length > 0 && <p className="text-xs text-muted-foreground">{t("kept", { count: c.kept.length })}</p>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">{t("finalCheck")}</p>
            </div>
          )
        )}
        <DialogFooter>
          {result || (preview && preview.classes.length === 0) || (error && !preview) ? (
            <Button type="button" onClick={onClose} data-testid="replan-close">
              {t("close")}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                {t("later")}
              </Button>
              <Button type="button" onClick={confirm} disabled={busy || !preview || preview.classes.length === 0} data-testid="replan-confirm">
                {busy ? t("confirming") : t("confirm", { count: preview?.total ?? 0 })}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// -------------------------------------------------------------------------------------------

/** The restore offer: sessions moved for the closure before the change that could go back to their day. */
export function RestoreDialog({ scope, ignoreHolidayId, onClose }: { scope: RestoreScope; ignoreHolidayId?: string; onClose: () => void }) {
  const t = useTranslations("holidays.replan.restore");
  const tr = useTranslations("holidays.replan");
  const errorText = useErrorText();
  const [preview, setPreview] = useState<ClosureRestorePreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<AppError | null>(null);
  const [result, setResult] = useState<ClosureRestoreResult | null>(null);
  const [busy, setBusy] = useState(false);
  const stamp = useStamp(preview?.timeZone ?? "Asia/Ho_Chi_Minh");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await previewClosureRestoreAction({ branchId: scope.branchId, startDate: scope.startDate, endDate: scope.endDate, ignoreHolidayId });
        if (cancelled) return;
        if (!r.ok) return setError(r.error);
        setPreview(r.data);
        // Everything is preselected: the owner or manager unticks what should stay.
        setSelected(new Set(r.data.classes.flatMap((c) => c.sessions.map((s) => s.cancelledId))));
        // Nothing to offer: close without a dialog.
        if (r.data.total === 0) onClose();
      } catch {
        if (!cancelled) setError({ code: "internal" });
      }
    })();
    return () => {
      cancelled = true;
    };
    // The scope is fixed for the lifetime of the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await confirmClosureRestoreAction({ holidayId: scope.holidayId, branchId: scope.branchId, startDate: scope.startDate, endDate: scope.endDate, cancelledSessionIds: [...selected].slice(0, 200) });
      if (r.ok) setResult(r.data);
      else setError(r.error);
    } catch {
      setError({ code: "internal" });
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const all = preview?.classes.flatMap((c) => c.sessions.map((s) => s.cancelledId)) ?? [];

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="restore-dialog">
        <DialogHeader>
          <DialogTitle>{result ? t("doneTitle") : t("title")}</DialogTitle>
          <DialogDescription>{result ? t("done", { moved: result.movedBack, added: result.added }) : preview ? t("intro") : t("loading")}</DialogDescription>
        </DialogHeader>
        {error && <ErrorBox text={errorText(error)} />}
        {result ? (
          <div className="flex flex-col gap-2 text-sm" data-testid="restore-result">
            {result.skipped.length > 0 && <p className="text-muted-foreground">{t("doneSkipped", { count: result.skipped.length })}</p>}
            {result.flagged > 0 ? <p>{t("doneFlagged", { count: result.flagged })}</p> : <p>{tr("doneClean")}</p>}
            <SessionGuestsResult guests={result.guests} />
          </div>
        ) : (
          preview &&
          preview.total > 0 && (
            <div className="flex flex-col gap-3">
              <label className="flex min-h-touch items-center gap-3 text-sm md:min-h-0">
                <input type="checkbox" className="size-4" checked={selected.size === all.length} onChange={(e) => setSelected(new Set(e.target.checked ? all : []))} />
                {t("selectAll")}
              </label>
              <ul className="flex flex-col gap-3">
                {preview.classes.map((c) => (
                  <li key={c.classId} className="flex flex-col gap-2 rounded-md border p-3 text-sm" data-restore-class={c.classCode}>
                    <span className="font-medium">
                      {c.classCode} <span className="font-normal text-muted-foreground">{c.className}</span>
                    </span>
                    {c.sessions.map((s) => (
                      <label key={s.cancelledId} className="flex min-h-touch flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2 md:min-h-0" data-restore-session={s.sequenceNo}>
                        <input type="checkbox" className="size-4" checked={selected.has(s.cancelledId)} onChange={(e) => toggle(s.cancelledId, e.target.checked)} />
                        <span className="font-medium">{tr("session", { n: s.sequenceNo })}</span>
                        <span className="tabular-nums">{stamp(s.startsAt)}</span>
                        <span className="text-muted-foreground">{s.how === "move_back" ? t("moveBack") : t("add")}</span>
                        <Problems problems={s.problems} />
                      </label>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )
        )}
        <DialogFooter>
          {result || (error && !preview) ? (
            <Button type="button" onClick={onClose} data-testid="restore-close">
              {tr("close")}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                {t("skip")}
              </Button>
              <Button type="button" onClick={confirm} disabled={busy || selected.size === 0 || !preview} data-testid="restore-confirm">
                {busy ? t("confirming") : t("confirm", { count: selected.size })}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** How many sessions could come back if the closure is removed (the delete dialog's hint). */
export function useRestoreCount(scope: Omit<RestoreScope, "holidayId"> & { ignoreHolidayId: string }, enabled: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    previewClosureRestoreAction({ branchId: scope.branchId, startDate: scope.startDate, endDate: scope.endDate, ignoreHolidayId: scope.ignoreHolidayId })
      .then((r) => !cancelled && r.ok && setCount(r.data.total))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled, scope.branchId, scope.startDate, scope.endDate, scope.ignoreHolidayId]);
  return count;
}
