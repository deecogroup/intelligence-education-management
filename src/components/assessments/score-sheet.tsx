"use client";

import { PencilIcon, RotateCwIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import { MAX_COMMENT_LENGTH, MAX_LEVEL_LENGTH } from "@/features/assessments/schema";
import { checkScore, formatDecimal } from "@/features/assessments/score";
import type { SheetView } from "@/features/assessments/service";
import { sheetSignature } from "@/features/assessments/signature";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { deleteSheetAction, saveResultsAction } from "./actions";
import { SheetFormDialog } from "./sheet-form-dialog";

type Draft = { score: string; level: string; comment: string };

const draftOf = (r: SheetView["rows"][number]): Draft => ({ score: formatDecimal(r.score), level: r.level ?? "", comment: r.comment ?? "" });
const sameDraft = (a: Draft, b: Draft) => a.score.trim() === b.score.trim() && a.level.trim() === b.level.trim() && a.comment.trim() === b.comment.trim();

type SaveError = { kind: "retry" } | { kind: "stale" } | { kind: "fields" } | { kind: "message"; error: AppError };

// Score entry of one class test (issue #173 AC1, AC2). One card per roster student on a phone (name
// and code, then score, level and comment in one column, 44 px fields, sticky save bar above the
// teacher's bottom navigation) and one grid row per student from md up. A score outside 0..top is
// refused with a message on the field, before and after the server answers (assessment_score_check
// is the last line). Only changed rows are sent; clearing all three fields removes the result.
// A save refused because someone else saved meanwhile asks for a reload.
export function ScoreSheetView({
  view,
  listHref,
  today,
  aboveBottomNav = false,
}: {
  view: SheetView;
  /** The class's test list (after deleting the sheet). */
  listHref: string;
  today: string;
  aboveBottomNav?: boolean;
}) {
  const t = useTranslations("assessments");
  const tk = useTranslations("assessments.kind");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const max = formatDecimal(view.sheet.maxScore);
  const [stored, setStored] = useState(view);
  const baseline = useMemo(() => new Map(stored.rows.map((r) => [r.studentId, draftOf(r)])), [stored]);
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map(baseline));
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [fieldErrors, setFieldErrors] = useState<Map<string, ErrorCode>>(new Map());
  const [error, setError] = useState<SaveError | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLOListElement>(null);

  // The page re-renders with fresh data after a save, a "Tải lại" or someone else's change. Our own
  // save already put the same data in `stored`, so typing that started meanwhile is kept; anything else
  // that differs from what is stored replaces it (the form shows what the database holds now).
  const incoming = sheetSignature(view);
  const [seen, setSeen] = useState(incoming);
  if (incoming !== seen) {
    setSeen(incoming);
    if (incoming !== sheetSignature(stored)) {
      setStored(view);
      setDrafts(new Map(view.rows.map((r) => [r.studentId, draftOf(r)])));
      setTouched(new Set());
      setFieldErrors(new Map());
      setError(null);
    }
  }

  const writable = stored.rows.filter((r) => r.canWrite);
  const dirty = writable.filter((r) => !sameDraft(drafts.get(r.studentId)!, baseline.get(r.studentId)!));
  const withScore = stored.rows.filter((r) => (drafts.get(r.studentId)?.score ?? "").trim() !== "").length;
  const readOnlyRows = stored.rows.some((r) => !r.canWrite);

  /** The message of a score problem: outside the scale or not a number. */
  const scoreProblem = (text: string): ErrorCode | null => {
    const c = checkScore(text, stored.sheet.maxScore);
    return c.ok ? null : c.reason === "above" ? "assessments.score_above_max" : "assessments.score_invalid";
  };
  const problemOf = (studentId: string): ErrorCode | null => {
    const server = fieldErrors.get(`${studentId}.score`);
    if (server) return server;
    return touched.has(studentId) ? scoreProblem(drafts.get(studentId)?.score ?? "") : null;
  };
  const text = (code: ErrorCode) => te(code as never, { max } as never);

  function update(studentId: string, patch: Partial<Draft>) {
    setDrafts((prev) => new Map(prev).set(studentId, { ...prev.get(studentId)!, ...patch }));
    if ("score" in patch) {
      setFieldErrors((prev) => {
        if (!prev.has(`${studentId}.score`)) return prev;
        const next = new Map(prev);
        next.delete(`${studentId}.score`);
        return next;
      });
    }
    setError((e) => (e?.kind === "stale" ? e : null));
  }

  function submit() {
    setError(null);
    // AC2: a score outside the scale is refused here and, as the last line, by the database.
    const bad = dirty.filter((r) => scoreProblem(drafts.get(r.studentId)!.score));
    if (bad.length > 0) {
      setTouched((prev) => new Set([...prev, ...bad.map((r) => r.studentId)]));
      setError({ kind: "fields" });
      listRef.current?.querySelector<HTMLElement>(`[data-student-id="${bad[0].studentId}"] [data-field="score"]`)?.focus();
      return;
    }
    if (dirty.length === 0) {
      toast.message(t("sheet.savedNothing"));
      return;
    }
    toast.dismiss();
    startTransition(async () => {
      let result: Result<{ view: SheetView }>;
      try {
        result = await saveResultsAction({
          sheetId: stored.sheet.id,
          rows: dirty.map((r) => {
            const d = drafts.get(r.studentId)!;
            return { studentId: r.studentId, assessmentId: r.assessmentId, version: r.version, score: d.score, level: d.level, comment: d.comment };
          }),
        });
      } catch {
        setError({ kind: "retry" });
        return;
      }
      if (!result.ok) {
        const code = result.error.code;
        if (code === "internal") return setError({ kind: "retry" });
        if (code === "conflict.stale") return setError({ kind: "stale" });
        const fields = Object.entries(result.error.fields ?? {});
        if (fields.length > 0) {
          setFieldErrors(new Map(fields));
          setTouched((prev) => new Set([...prev, ...fields.map(([k]) => k.split(".")[0])]));
          return setError({ kind: "fields" });
        }
        return setError({ kind: "message", error: result.error });
      }
      const fresh = result.data.view;
      setStored(fresh);
      setDrafts(new Map(fresh.rows.map((r) => [r.studentId, draftOf(r)])));
      setTouched(new Set());
      setFieldErrors(new Map());
      toast.success(t("sheet.saved"));
      router.refresh();
    });
  }

  function remove() {
    startTransition(async () => {
      let result: Result<{ classId: string }>;
      try {
        result = await deleteSheetAction({ id: stored.sheet.id });
      } catch {
        setError({ kind: "retry" });
        setDeleting(false);
        return;
      }
      if (!result.ok) {
        setDeleting(false);
        return setError(result.error.code === "internal" ? { kind: "retry" } : { kind: "message", error: result.error });
      }
      toast.success(t("sheet.deleted"));
      router.push(listHref);
      router.refresh();
    });
  }

  const s = stored.sheet;
  return (
    <div className="flex flex-col gap-4" data-testid="score-sheet">
      <Card data-testid="score-sheet-summary">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h2 className="text-base font-semibold">{tk(s.kind)}</h2>
          </CardTitle>
          {s.canChange && (
            <span className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" aria-label={t("sheet.edit")} onClick={() => setEditing(true)} data-testid="assessment-edit">
                <PencilIcon aria-hidden />
                {t("sheet.editShort")}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" aria-label={t("sheet.delete")} onClick={() => setDeleting(true)} data-testid="assessment-delete">
                <Trash2Icon aria-hidden />
                {t("sheet.deleteShort")}
              </Button>
            </span>
          )}
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 text-sm min-[400px]:grid-cols-2">
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground">{t("sheet.date")}</dt>
              <dd className="tabular-nums" data-testid="score-sheet-date">
                {formatDate(s.assessedOn)}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground">{t("sheet.scale")}</dt>
              <dd className="break-words" data-testid="score-sheet-scale">
                {t("sheet.scaleValue", { scale: s.scale, max })}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {stored.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="score-sheet-empty">
          {t("sheet.rosterEmpty")}
        </p>
      ) : (
        <>
          <p className="text-sm tabular-nums" aria-live="polite" data-testid="score-sheet-progress">
            {t("sheet.progress", { count: withScore, total: stored.rows.length })}
          </p>
          {readOnlyRows && (
            <p className="rounded-md bg-muted p-3 text-sm" role="status" data-testid="score-sheet-readonly">
              {writable.length === 0 ? t("sheet.readOnlyAll") : t("sheet.readOnlyNote")}
            </p>
          )}
          <div className="hidden grid-cols-[minmax(0,1.3fr)_7rem_12rem_minmax(0,2fr)] gap-x-4 px-3 text-xs font-medium text-muted-foreground md:grid" aria-hidden>
            <span />
            <span>{t("sheet.score")}</span>
            <span>{t("sheet.level")}</span>
            <span>{t("sheet.comment")}</span>
          </div>
          <ol ref={listRef} className="flex flex-col gap-3" aria-label={t("sheet.listLabel")}>
            {stored.rows.map((r, i) => {
              const d = drafts.get(r.studentId)!;
              const problem = problemOf(r.studentId);
              const levelError = fieldErrors.get(`${r.studentId}.level`);
              const commentError = fieldErrors.get(`${r.studentId}.comment`);
              const base = `${ids}-${i}`;
              return (
                <li
                  key={r.studentId}
                  data-student-id={r.studentId}
                  data-invalid={problem ? "true" : undefined}
                  className={cn(
                    "flex flex-col gap-3 rounded-lg border bg-card p-3 md:grid md:grid-cols-[minmax(0,1.3fr)_7rem_12rem_minmax(0,2fr)] md:items-start md:gap-x-4",
                    problem && "border-2 border-destructive bg-destructive/5",
                  )}
                >
                  <div className="flex min-w-0 items-baseline gap-2 md:pt-2">
                    <span className="w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="flex min-w-0 flex-col" id={`${base}-name`}>
                      <span className="font-medium break-words">{r.fullName}</span>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="tabular-nums">{r.studentCode}</span>
                        {!r.onRoster && <Badge variant="outline">{t("sheet.left")}</Badge>}
                        {!r.canWrite && <Badge variant="secondary">{t("sheet.readOnlyRow")}</Badge>}
                      </span>
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 md:contents">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`${base}-score`} className="text-xs text-muted-foreground md:sr-only">
                        {t("sheet.score")}
                      </Label>
                      <Input
                        id={`${base}-score`}
                        data-field="score"
                        inputMode="decimal"
                        autoComplete="off"
                        value={d.score}
                        disabled={!r.canWrite}
                        placeholder={t("sheet.scorePlaceholder", { max })}
                        aria-invalid={problem ? true : undefined}
                        aria-describedby={problem ? `${base}-score-error` : undefined}
                        aria-label={`${t("sheet.score")} ${r.fullName}`}
                        onChange={(e) => update(r.studentId, { score: e.target.value })}
                        onBlur={() => setTouched((prev) => new Set(prev).add(r.studentId))}
                        data-testid="score-input"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`${base}-level`} className="text-xs text-muted-foreground md:sr-only">
                        {t("sheet.level")}
                      </Label>
                      <Input
                        id={`${base}-level`}
                        data-field="level"
                        value={d.level}
                        maxLength={MAX_LEVEL_LENGTH}
                        disabled={!r.canWrite}
                        autoComplete="off"
                        aria-invalid={levelError ? true : undefined}
                        aria-label={`${t("sheet.level")} ${r.fullName}`}
                        onChange={(e) => update(r.studentId, { level: e.target.value })}
                        data-testid="level-input"
                      />
                    </div>
                    <div className="col-span-2 flex flex-col gap-1 md:col-span-1">
                      <Label htmlFor={`${base}-comment`} className="text-xs text-muted-foreground md:sr-only">
                        {t("sheet.comment")}
                      </Label>
                      <Input
                        id={`${base}-comment`}
                        data-field="comment"
                        value={d.comment}
                        maxLength={MAX_COMMENT_LENGTH}
                        disabled={!r.canWrite}
                        autoComplete="off"
                        aria-invalid={commentError ? true : undefined}
                        aria-label={`${t("sheet.comment")} ${r.fullName}`}
                        onChange={(e) => update(r.studentId, { comment: e.target.value })}
                        data-testid="comment-input"
                      />
                    </div>
                  </div>
                  {problem && (
                    <p id={`${base}-score-error`} role="alert" className="text-sm font-medium text-destructive md:col-span-4 md:pl-8" data-testid="score-error">
                      {text(problem)}
                    </p>
                  )}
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
        data-testid="score-sheet-save-bar"
      >
        {error && (
          <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="score-sheet-error">
            <p>
              {error.kind === "retry"
                ? t("sheet.saveFailed")
                : error.kind === "stale"
                  ? t("sheet.stale")
                  : error.kind === "fields"
                    ? t("sheet.outsideScale")
                    : text(error.error.code)}
            </p>
            {error.kind === "stale" && (
              <Button type="button" variant="outline" className="h-touch self-start md:h-10" onClick={() => router.refresh()} data-testid="score-sheet-reload">
                <RotateCwIcon aria-hidden />
                {t("sheet.reload")}
              </Button>
            )}
          </div>
        )}
        {writable.length > 0 && (
          <Button
            type="button"
            size="lg"
            className="w-full md:h-10 md:w-auto md:self-start md:text-sm"
            onClick={submit}
            disabled={pending || error?.kind === "stale"}
            data-testid="score-sheet-save"
          >
            {pending ? t("sheet.saving") : error?.kind === "retry" ? t("sheet.retry") : t("sheet.save")}
          </Button>
        )}
      </div>

      {editing && (
        <SheetFormDialog
          classId={s.classId}
          open
          onOpenChange={(o) => !o && setEditing(false)}
          sheet={{ id: s.id, version: s.version, kind: s.kind, assessedOn: s.assessedOn, maxScore: s.maxScore, scale: s.scale }}
          today={today}
        />
      )}
      <Dialog open={deleting} onOpenChange={(o) => !pending && setDeleting(o)}>
        <DialogContent data-testid="assessment-delete-dialog">
          <DialogHeader>
            <DialogTitle>{t("sheet.deleteTitle")}</DialogTitle>
            <DialogDescription>{t("sheet.deleteBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setDeleting(false)} disabled={pending}>
              {t("form.cancel")}
            </Button>
            <Button type="button" variant="destructive" className="h-touch md:h-10" onClick={remove} disabled={pending} data-testid="assessment-delete-confirm">
              {t("sheet.deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
