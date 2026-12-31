"use client";

import {
  ExternalLinkIcon,
  PlusIcon,
  RotateCwIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { CORRECTION_REASONS } from "@/features/attendance/sheet";
import {
  CONTENT_PARTS,
  MAX_CARRY_OVER_NOTE,
  MAX_EXERCISE_INSTRUCTIONS,
  MAX_REPORT_EXERCISES,
  MAX_LESSON_REPORT_TEXT,
  MAX_REPORT_MATERIALS,
  MAX_TOPIC,
  type ContentPart,
  type ExerciseDraft,
  type LessonReportForm,
} from "@/features/lesson-reports/form";
import type {
  LessonReportSaved,
  LessonReportView,
  LocalMoment,
} from "@/features/lesson-reports/service";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { saveLessonReportAction } from "./actions";
import { requestLessonSummary, type SummaryOutcome } from "./summary-client";
import { applyOutcome, needsReplaceConfirm, type SummaryDraft, type SummaryPhase } from "./summary-draft";
import { DateInput } from "@/components/ui/date-input";

const textarea =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:text-sm";

const at = (m: LocalMoment | null) => ({
  time: m?.time ?? "",
  date: m?.date ?? "",
});

type Draft = {
  coverage: LessonReportForm["coverage"];
  topic: string;
  content: Record<ContentPart, string>;
  notCovered: ContentPart[];
  carryOverNote: string;
  materials: { label: string; url: string }[];
  teacherNote: string;
  /** A draft was accepted and the note has not been empty since (#699): sent with the save. */
  aiAssisted: boolean;
  exercises: ExerciseRow[];
};

/** An exercise row being edited (#93): texts as typed; `added` rows can be removed. */
type ExerciseRow = {
  key: string;
  id: string | null;
  title: string;
  instructions: string;
  link: string;
  dueDate: string;
  ticked: boolean;
  added: boolean;
};

let nextKey = 0;
const exerciseRow = (e: ExerciseDraft): ExerciseRow => ({
  key: e.id ?? `planned-${++nextKey}`,
  id: e.id,
  title: e.title,
  instructions: e.instructions ?? "",
  link: e.link ?? "",
  dueDate: e.dueDate ?? "",
  ticked: e.ticked,
  added: false,
});

function toDraft(f: LessonReportForm, exercises: ExerciseDraft[]): Draft {
  return {
    coverage: f.coverage,
    topic: f.topic,
    content: {
      vocabulary: f.content.vocabulary ?? "",
      grammar: f.content.grammar ?? "",
      skills: f.content.skills ?? "",
    },
    notCovered: f.notCovered,
    carryOverNote: f.carryOverNote ?? "",
    materials: f.materials.map((m) => ({ ...m })),
    teacherNote: f.teacherNote ?? "",
    aiAssisted: f.aiAssisted,
    exercises: exercises.map(exerciseRow),
  };
}

type SaveError =
  | { kind: "retry" }
  | { kind: "stale" }
  | { kind: "message"; error: AppError };

// Lesson report (issue #92), phone-first: one column at 375 px, inputs at least 44 px high and a
// sticky save button (AC7). Pre-filled from the session's syllabus lesson (AC1) or the part the
// previous session left (AC3); empty without a lesson, topic required (AC5). "Học chưa hết bài"
// asks which parts were not covered; they carry over to the next session (AC3). After the
// teacher's window the owner or a branch manager picks a reason before saving (AC2). Read-only
// for the other roles, the covered class teacher, a closed window, or before attendance.
export function LessonReportFormView({
  view,
  aboveBottomNav = false,
  attendanceHref,
}: {
  view: LessonReportView;
  aboveBottomNav?: boolean;
  attendanceHref?: string;
}) {
  return view.canSave ? (
    // A save refreshes the page: the new version remounts the form with the stored rows (new
    // exercise ids included).
    <EditableReport
      key={view.version ?? "new"}
      view={view}
      aboveBottomNav={aboveBottomNav}
    />
  ) : (
    <ReadOnlyReport view={view} attendanceHref={attendanceHref} />
  );
}

function LessonHeading({ view }: { view: LessonReportView }) {
  const t = useTranslations("lessonReport");
  if (view.lesson) {
    return (
      <p className="font-medium break-words" data-testid="lesson-report-lesson">
        {t("lesson", {
          number: view.lesson.sequenceNo,
          title: view.lesson.title,
        })}
      </p>
    );
  }
  return view.canSave ? (
    <p
      className="rounded-md bg-muted p-3 text-sm"
      role="status"
      data-testid="lesson-report-no-lesson"
    >
      {t("noLesson")}
    </p>
  ) : null;
}

function EditableReport({
  view,
  aboveBottomNav,
}: {
  view: LessonReportView;
  aboveBottomNav: boolean;
}) {
  const t = useTranslations("lessonReport");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [draft, setDraft] = useState<Draft>(() =>
    toDraft(view.form, view.exercises),
  );
  const [version, setVersion] = useState<number | null>(view.version);
  const [fields, setFields] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<SaveError | null>(null);
  const [reasonOpen, setReasonOpen] = useState(false);
  // "Lưu báo cáo" with a summary draft still open asks first (#699); the note tells the form whether one is open.
  const [draftWarnOpen, setDraftWarnOpen] = useState(false);
  const summaryDraftOpen = useRef(false);
  const draftTextRef = useRef<HTMLTextAreaElement>(null);
  const saveBackRef = useRef<HTMLButtonElement>(null);
  // After "Lưu không kèm bản tóm tắt" the reason dialog may open: focus must not be pulled back to the draft.
  const keepFocusAway = useRef(false);
  const [pending, startTransition] = useTransition();

  const errorText = (e: AppError) =>
    // The flag was switched off after the teacher accepted a draft: the note must be cleared and typed again.
    e.code === "lesson_summary.off"
      ? t("summary.offOnSave")
      : te(e.code as never, (e.meta ?? {}) as never);
  const fieldError = (path: string) =>
    fields[path] ? te(fields[path] as never, { date: formatDate(view.sessionDay) } as never) : null;
  const aria = (path: string) =>
    fields[path]
      ? {
          "aria-invalid": true as const,
          "aria-describedby": `${ids}-${path}-error`,
        }
      : {};
  const errorLine = (path: string) =>
    fields[path] ? (
      <p id={`${ids}-${path}-error`} className="text-xs text-destructive">
        {fieldError(path)}
      </p>
    ) : null;

  function update(patch: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...patch }));
    setError((e) => (e?.kind === "stale" ? e : null));
    // Editing a field clears its error (what is left over: any of its inputs).
    const keys = Object.keys(patch);
    if (
      keys.some(
        (k) =>
          k === "coverage" ||
          k === "notCovered" ||
          k === "carryOverNote" ||
          k === "content",
      )
    )
      keys.push("notCovered");
    setFields((f) =>
      Object.fromEntries(
        Object.entries(f).filter(
          ([path]) => !keys.some((k) => path === k || path.startsWith(`${k}.`)),
        ),
      ),
    );
  }

  function submit() {
    setError(null);
    const local: Record<string, ErrorCode> = {};
    if (draft.topic.trim() === "") local.topic = "validation.required";
    if (
      draft.coverage === "partial" &&
      draft.notCovered.filter((p) => draft.content[p].trim()).length === 0 &&
      draft.carryOverNote.trim() === ""
    ) {
      local.notCovered = "validation.required";
    }
    draft.exercises.forEach((e, i) => {
      if (!e.ticked) return;
      if (e.title.trim() === "")
        local[`exercises.${i}.title`] = "validation.required";
      if (e.dueDate === "")
        local[`exercises.${i}.dueDate`] = "validation.required";
      else if (e.dueDate < view.sessionDay)
        local[`exercises.${i}.dueDate`] = "lesson_report.due_before_session";
    });
    setFields(local);
    if (Object.keys(local).length > 0) {
      const first = Object.keys(local)[0];
      // Without a part to tick, the note is where the answer goes.
      (
        document.getElementById(`${ids}-${first}`) ??
        document.getElementById(`${ids}-carryOverNote`)
      )?.focus();
      return;
    }
    if (summaryDraftOpen.current) return setDraftWarnOpen(true);
    proceed();
  }

  function proceed() {
    if (view.correctionNeedsReason) return setReasonOpen(true);
    send(null);
  }

  function send(reasonCode: OverrideReasonCode | null) {
    toast.dismiss();
    // Blank material rows are not sent; the server's `materials.N.*` errors name sent rows.
    const sentRows = draft.materials.flatMap((m, i) =>
      m.label.trim() || m.url.trim() ? [i] : [],
    );
    // Only ticked exercises are sent; the server's `exercises.N.*` errors name sent rows.
    const sentExercises = draft.exercises.flatMap((e, i) =>
      e.ticked ? [i] : [],
    );
    startTransition(async () => {
      let result: Result<LessonReportSaved>;
      try {
        result = await saveLessonReportAction({
          sessionId: view.session.id,
          syllabusLessonId: view.lesson?.id ?? null,
          version,
          coverage: draft.coverage,
          topic: draft.topic,
          content: draft.content,
          notCovered: draft.coverage === "partial" ? draft.notCovered : [],
          carryOverNote:
            draft.coverage === "partial" ? draft.carryOverNote : "",
          materials: sentRows.map((i) => draft.materials[i]),
          teacherNote: draft.teacherNote,
          aiAssisted: draft.aiAssisted && draft.teacherNote.trim() !== "",
          exercises: sentExercises.map((i) => {
            const e = draft.exercises[i];
            return {
              id: e.id,
              title: e.title,
              instructions: e.instructions,
              link: e.link,
              dueDate: e.dueDate,
            };
          }),
          reasonCode,
        });
      } catch {
        // Weak connection: the form stays as typed; the version check keeps a retry safe.
        setError({ kind: "retry" });
        return;
      }
      if (!result.ok) {
        if (result.error.code === "internal")
          return setError({ kind: "retry" });
        if (result.error.code === "conflict.stale") {
          setReasonOpen(false);
          return setError({ kind: "stale" });
        }
        setFields(
          Object.fromEntries(
            Object.entries(result.error.fields ?? {}).map(([path, code]) => [
              path
                .replace(
                  /^materials\.(\d+)\./,
                  (_, n: string) => `materials.${sentRows[Number(n)] ?? n}.`,
                )
                .replace(
                  /^exercises\.(\d+)\./,
                  (_, n: string) =>
                    `exercises.${sentExercises[Number(n)] ?? n}.`,
                ),
              code,
            ]),
          ),
        );
        if (result.error.code !== "validation.invalid" || !result.error.fields)
          setError({ kind: "message", error: result.error });
        if (
          result.error.code === "lesson_report.closed" ||
          result.error.code === "lesson_report.session_cancelled"
        )
          setReasonOpen(false);
        return;
      }
      setReasonOpen(false);
      setVersion(result.data.version);
      toast.success(result.data.changed ? t("saved") : t("unchanged"));
      router.refresh();
    });
  }

  const partial = draft.coverage === "partial";
  const filledParts = CONTENT_PARTS.filter((p) => draft.content[p].trim());

  return (
    <form
      className="flex flex-col gap-5"
      data-testid="lesson-report-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      noValidate
    >
      <LessonHeading view={view} />
      {view.carriedOver && <CarriedOver view={view} />}
      {view.correctionNeedsReason && (
        <p
          className="rounded-md border border-warning bg-warning/10 p-3 text-sm"
          role="status"
          data-testid="lesson-report-after-window"
        >
          {t("afterWindow", at(view.window.lastEditAt))}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-topic`}>{t("topic")}</Label>
        <Input
          id={`${ids}-topic`}
          value={draft.topic}
          maxLength={MAX_TOPIC}
          required
          className="h-touch md:h-10"
          onChange={(e) => update({ topic: e.target.value })}
          {...aria("topic")}
        />
        {errorLine("topic")}
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t("covered")}</legend>
        {CONTENT_PARTS.map((p) => (
          <div key={p} className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-content.${p}`} className="font-normal">
              {t(`part.${p}`)}
            </Label>
            <textarea
              id={`${ids}-content.${p}`}
              className={cn(textarea, "min-h-touch")}
              rows={3}
              maxLength={MAX_LESSON_REPORT_TEXT}
              value={draft.content[p]}
              onChange={(e) =>
                update({ content: { ...draft.content, [p]: e.target.value } })
              }
              {...aria(`content.${p}`)}
            />
            {errorLine(`content.${p}`)}
          </div>
        ))}
      </fieldset>

      <fieldset
        className="flex flex-col gap-2"
        data-testid="lesson-report-coverage"
      >
        <legend className="mb-1 text-sm font-medium">
          {t("coverage.label")}
        </legend>
        {(["full", "partial"] as const).map((c) => (
          <label
            key={c}
            className="flex min-h-touch items-center gap-3 rounded-md border px-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
          >
            <input
              type="radio"
              name={`${ids}-coverage`}
              value={c}
              className="size-5"
              checked={draft.coverage === c}
              onChange={() => update({ coverage: c })}
            />
            <span>{t(`coverage.${c}`)}</span>
          </label>
        ))}
      </fieldset>

      {partial && (
        <fieldset
          className="flex flex-col gap-2 rounded-md border border-warning/50 p-3"
          data-testid="lesson-report-not-covered"
          aria-describedby={`${ids}-notCovered-hint`}
        >
          <legend className="px-1 text-sm font-medium">
            {t("notCovered")}
          </legend>
          <p
            id={`${ids}-notCovered-hint`}
            className="text-xs text-muted-foreground"
          >
            {t("notCoveredHint")}
          </p>
          {filledParts.map((p, i) => (
            <label key={p} className="flex min-h-touch items-center gap-3">
              <input
                id={i === 0 ? `${ids}-notCovered` : undefined}
                type="checkbox"
                className="size-5"
                checked={draft.notCovered.includes(p)}
                onChange={(e) =>
                  update({
                    notCovered: e.target.checked
                      ? [...draft.notCovered, p]
                      : draft.notCovered.filter((x) => x !== p),
                  })
                }
              />
              <span>{t(`part.${p}`)}</span>
            </label>
          ))}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-carryOverNote`} className="font-normal">
              {t("carryOverNote")}
            </Label>
            <textarea
              id={`${ids}-carryOverNote`}
              className={cn(textarea, "min-h-touch")}
              rows={2}
              maxLength={MAX_CARRY_OVER_NOTE}
              value={draft.carryOverNote}
              onChange={(e) => update({ carryOverNote: e.target.value })}
              {...aria("carryOverNote")}
            />
          </div>
          {fields.notCovered && (
            <p
              id={`${ids}-notCovered-error`}
              role="alert"
              className="text-sm text-destructive"
            >
              {te("lesson_report.carry_over_required")}
            </p>
          )}
        </fieldset>
      )}

      <fieldset
        className="flex flex-col gap-3"
        data-testid="lesson-report-materials"
      >
        <legend className="mb-1 text-sm font-medium">{t("materials")}</legend>
        {draft.materials.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("materialsEmpty")}</p>
        )}
        {draft.materials.map((m, k) => (
          <div
            key={k}
            className="flex flex-col gap-2 rounded-md border p-3 md:grid md:grid-cols-[1fr_2fr_auto] md:items-end md:border-0 md:p-0"
          >
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${ids}-materials.${k}.label`}
                className="font-normal"
              >
                {t("materialLabel")}
              </Label>
              <Input
                id={`${ids}-materials.${k}.label`}
                value={m.label}
                maxLength={120}
                className="h-touch md:h-10"
                onChange={(e) =>
                  update({
                    materials: draft.materials.map((x, j) =>
                      j === k ? { ...x, label: e.target.value } : x,
                    ),
                  })
                }
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${ids}-materials.${k}.url`}
                className="font-normal"
              >
                {t("materialUrl")}
              </Label>
              <Input
                id={`${ids}-materials.${k}.url`}
                value={m.url}
                maxLength={500}
                inputMode="url"
                className="h-touch md:h-10"
                onChange={(e) =>
                  update({
                    materials: draft.materials.map((x, j) =>
                      j === k ? { ...x, url: e.target.value } : x,
                    ),
                  })
                }
                {...aria(`materials.${k}.url`)}
              />
              {errorLine(`materials.${k}.url`)}
            </div>
            <Button
              type="button"
              variant="ghost"
              className="h-touch self-end md:h-10"
              aria-label={t("removeMaterial", { label: m.label || m.url })}
              onClick={() =>
                update({ materials: draft.materials.filter((_, j) => j !== k) })
              }
            >
              <Trash2Icon aria-hidden />
            </Button>
          </div>
        ))}
        {draft.materials.length < MAX_REPORT_MATERIALS && (
          <Button
            type="button"
            variant="outline"
            className="h-touch self-start md:h-10"
            onClick={() =>
              update({
                materials: [...draft.materials, { label: "", url: "" }],
              })
            }
          >
            <PlusIcon aria-hidden />
            {t("addMaterial")}
          </Button>
        )}
      </fieldset>

      <ExercisesEditor
        rows={draft.exercises}
        sessionDay={view.sessionDay}
        defaultDueDate={view.defaultDueDate}
        fieldError={(path) => (fields[path] ? fieldError(path) : null)}
        ids={ids}
        onChange={(exercises) => update({ exercises })}
      />

      <TeacherNote
        id={`${ids}-teacherNote`}
        value={draft.teacherNote}
        onChange={(teacherNote) =>
          update({
            teacherNote,
            ...(teacherNote.trim() === "" ? { aiAssisted: false } : {}),
          })
        }
        onAccept={(teacherNote) =>
          update({ teacherNote, aiAssisted: teacherNote.trim() !== "" })
        }
        draftTextRef={draftTextRef}
        onDraftOpenChange={(open) => {
          summaryDraftOpen.current = open;
        }}
        sessionId={view.session.id}
        canSummarize={view.canSummarize}
        getRequest={() => ({
          topic: draft.topic,
          content: draft.content,
          coverage: draft.coverage,
          notCovered: draft.coverage === "partial" ? draft.notCovered : [],
          teacherNote: draft.teacherNote,
        })}
      />

      <div
        className={cn(
          "sticky z-30 -mx-4 flex flex-col gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur md:static md:mx-0 md:border-t-0 md:bg-transparent md:px-0 md:py-0",
          aboveBottomNav
            ? "bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))]"
            : "bottom-0",
        )}
        data-testid="lesson-report-save-bar"
      >
        {error && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            data-testid="lesson-report-error"
          >
            <p>
              {error.kind === "retry"
                ? t("saveFailed")
                : error.kind === "stale"
                  ? t("stale")
                  : errorText(error.error)}
            </p>
            {error.kind === "stale" && (
              <Button
                type="button"
                variant="outline"
                className="h-touch self-start md:h-10"
                onClick={() => window.location.reload()}
              >
                <RotateCwIcon aria-hidden />
                {t("reload")}
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1 md:flex-row md:items-center md:gap-4">
          <Button
            type="submit"
            size="lg"
            className="w-full md:h-10 md:w-auto md:text-sm"
            disabled={pending || error?.kind === "stale"}
            data-testid="lesson-report-save"
          >
            {pending
              ? t("saving")
              : error?.kind === "retry"
                ? t("retry")
                : t("save")}
          </Button>
          {view.savedAt && (
            <p className="text-xs text-muted-foreground">
              {t("lastSaved", at(view.savedAt))}
            </p>
          )}
        </div>
      </div>

      <Dialog open={draftWarnOpen} onOpenChange={setDraftWarnOpen}>
        <DialogContent
          data-testid="lesson-summary-save-confirm"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            saveBackRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!keepFocusAway.current) draftTextRef.current?.focus();
            keepFocusAway.current = false;
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("summary.saveTitle")}</DialogTitle>
            <DialogDescription>{t("summary.saveBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="h-touch md:h-10"
              data-testid="lesson-summary-save-without"
              onClick={() => {
                keepFocusAway.current = true;
                setDraftWarnOpen(false);
                proceed();
              }}
            >
              {t("summary.saveWithout")}
            </Button>
            <Button
              type="button"
              ref={saveBackRef}
              className="h-touch md:h-10"
              data-testid="lesson-summary-save-back"
              onClick={() => setDraftWarnOpen(false)}
            >
              {t("summary.saveBack")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReasonDialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        pending={pending}
        error={error?.kind === "message" ? errorText(error.error) : null}
        onConfirm={(code) => send(code)}
      />
    </form>
  );
}

/**
 * The teacher's note and, when `canSummarize`, the "Viết tóm tắt" button (issue #138, ADR 0031): the draft comes in
 * its own editable box and saving ignores it; "Dùng bản này" replaces the note, only "Lưu báo cáo" stores it. An
 * error sits under the button and the report stays savable. One try, ten seconds. Phone fixes (#699): a new draft or
 * an error scrolls into view above the sticky save bar, focus returns to the note after accept or discard, a draft
 * stays until a new one arrives (also when the call fails) and an edited draft is only replaced after asking.
 */
function TeacherNote({
  id,
  value,
  onChange,
  onAccept,
  onDraftOpenChange,
  draftTextRef,
  sessionId,
  canSummarize,
  getRequest,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** "Dùng bản này": the note becomes the draft and is marked as written with AI help (#699). */
  onAccept: (value: string) => void;
  /** Whether a draft is open, so that saving the report can ask first. */
  onDraftOpenChange: (open: boolean) => void;
  /** The draft's text box, where focus returns when a dialog closes. */
  draftTextRef: React.RefObject<HTMLTextAreaElement | null>;
  sessionId: string;
  canSummarize: boolean;
  getRequest: () => Parameters<typeof requestLessonSummary>[1];
}) {
  const t = useTranslations("lessonReport");
  const ts = useTranslations("lessonReport.summary");
  const te = useTranslations("errors");
  const [phase, setPhase] = useState<SummaryPhase>({ status: "idle" });
  const [draft, setDraft] = useState<SummaryDraft | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Counts the outcomes that must be brought into view (a new draft or an error).
  const [seen, setSeen] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  // Leaving the form cancels a call in flight.
  useEffect(() => () => abort.current?.abort(), []);
  const open = draft !== null;
  useEffect(() => onDraftOpenChange(open), [open, onDraftOpenChange]);
  // The sticky save bar covers the bottom of the page on a phone; `scroll-mb-*` on the targets keeps them above it.
  useEffect(() => {
    if (seen > 0) (errorRef.current ?? draftRef.current)?.scrollIntoView({ block: "nearest" });
  }, [seen]);

  async function write() {
    const req = getRequest();
    if (req.topic.trim() === "") {
      setPhase({ status: "error", kind: "topic" });
      return setSeen((n) => n + 1);
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ status: "writing" });
    const out: SummaryOutcome = await requestLessonSummary(sessionId, req, controller.signal);
    if (controller.signal.aborted || abort.current !== controller) return;
    // Only now does a new draft take the place of the old one; a failure keeps the old one.
    // (The draft text box is read-only while waiting, so the old draft cannot change under the new one.)
    setDraft((d) => applyOutcome(d, out).draft);
    setPhase(applyOutcome(null, out).phase);
    setSeen((n) => n + 1);
  }
  function onWrite() {
    if (needsReplaceConfirm(draft)) setConfirmOpen(true);
    else void write();
  }
  function close(accepted: string | null) {
    abort.current?.abort();
    if (accepted !== null) onAccept(accepted);
    setDraft(null);
    setPhase({ status: "idle" });
    // The button that was pressed is gone: the keyboard goes on in the note.
    noteRef.current?.focus();
  }

  const writing = phase.status === "writing";
  return (
    <div className="flex flex-col gap-1.5" data-testid="lesson-report-note">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{t("teacherNote")}</Label>
        {canSummarize && (
          <Button
            type="button"
            variant="outline"
            className="h-touch md:h-10"
            disabled={writing}
            aria-busy={writing || undefined}
            onClick={onWrite}
            data-testid="lesson-summary-write"
          >
            <SparklesIcon aria-hidden />
            {writing ? ts("writing") : ts("write")}
          </Button>
        )}
      </div>
      <textarea
        id={id}
        ref={noteRef}
        className={cn(textarea, "min-h-touch focus:border-ring focus:ring-2 focus:ring-ring/40 focus:outline-none")}
        rows={3}
        maxLength={MAX_LESSON_REPORT_TEXT}
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(e.target.value)}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t("teacherNoteHint")}
      </p>
      {phase.status === "error" && (
        <p
          ref={errorRef}
          role="alert"
          className="scroll-mb-44 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive md:scroll-mb-4"
          data-testid="lesson-summary-error"
        >
          {phase.kind === "topic"
            ? ts("topicRequired")
            : phase.kind === "off"
              ? te("lesson_summary.off")
              : te("lesson_summary.unavailable")}
        </p>
      )}
      {writing && (
        <p className="text-sm text-muted-foreground" role="status" data-testid="lesson-summary-writing">
          {ts("writing")}
        </p>
      )}
      {draft && (
        <section
          ref={draftRef}
          aria-label={ts("draftLabel")}
          className="flex scroll-mb-44 flex-col gap-2.5 rounded-md border border-primary/40 bg-primary/5 p-3 md:scroll-mb-4"
          data-testid="lesson-summary-draft"
        >
          <h2 className="text-base font-semibold">{ts("draftLabel")}</h2>
          <p className="text-xs text-muted-foreground">{ts("hint")}</p>
          {draft.namesRemoved && (
            <p
              role="status"
              className="rounded-md border border-warning bg-warning/10 p-2 text-sm"
              data-testid="lesson-summary-names-removed"
            >
              {ts("namesRemoved")}
            </p>
          )}
          <textarea
            className={cn(textarea, "min-h-touch")}
            rows={8}
            maxLength={1000}
            value={draft.text}
            aria-label={ts("draftLabel")}
            data-testid="lesson-summary-text"
            ref={draftTextRef}
            readOnly={writing}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          />
          <div className="flex flex-wrap gap-2" data-testid="lesson-summary-draft-actions">
            <Button
              type="button"
              className="h-touch flex-1 md:h-10 md:flex-none"
              data-testid="lesson-summary-accept"
              onClick={() => close(draft.text)}
            >
              {ts("accept")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-touch flex-1 md:h-10 md:flex-none"
              data-testid="lesson-summary-discard"
              onClick={() => close(null)}
            >
              {ts("discard")}
            </Button>
          </div>
        </section>
      )}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent
          data-testid="lesson-summary-replace-confirm"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            keepRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            draftTextRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{ts("replaceTitle")}</DialogTitle>
            <DialogDescription>{ts("replaceBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="h-touch md:h-10"
              data-testid="lesson-summary-replace-yes"
              onClick={() => {
                setConfirmOpen(false);
                void write();
              }}
            >
              {ts("replaceConfirm")}
            </Button>
            <Button
              type="button"
              ref={keepRef}
              className="h-touch md:h-10"
              data-testid="lesson-summary-replace-keep"
              onClick={() => setConfirmOpen(false)}
            >
              {ts("replaceKeep")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CarriedOver({ view }: { view: LessonReportView }) {
  const t = useTranslations("lessonReport");
  const c = view.carriedOver!;
  const parts = CONTENT_PARTS.filter((p) => c.parts[p]);
  return (
    <div
      className="flex flex-col gap-1 rounded-md border border-warning bg-warning/10 p-3 text-sm"
      role="status"
      data-testid="lesson-report-carried"
    >
      <p>{c.sameLesson ? t("carriedSame") : t("carriedOther")}</p>
      {!c.sameLesson && parts.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {parts.map((p) => (
            <li key={p} className="break-words whitespace-pre-line">
              <span className="font-medium">{t(`part.${p}`)}:</span>{" "}
              {c.parts[p]}
            </li>
          ))}
        </ul>
      )}
      {c.note && (
        <p className="break-words whitespace-pre-line">
          {t("carriedNote", { note: c.note })}
        </p>
      )}
    </div>
  );
}

function ReasonDialog({
  open,
  onOpenChange,
  pending,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  error: string | null;
  onConfirm: (code: OverrideReasonCode) => void;
}) {
  const t = useTranslations("lessonReport.reasonDialog");
  const tr = useTranslations("lessonReport");
  const ta = useTranslations("attendance");
  const ids = useId();
  const [reason, setReason] = useState<OverrideReasonCode | "">("");
  const [missing, setMissing] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent data-testid="lesson-report-reason-dialog">
        <div className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-reason`}>{t("label")}</Label>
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
                <SelectValue placeholder={t("placeholder")} />
              </SelectTrigger>
              <SelectContent>
                {CORRECTION_REASONS.map((r) => (
                  <SelectItem key={r} value={r}>
                    {ta(`reason.${r}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {missing && (
              <p
                className="text-xs text-destructive"
                id={`${ids}-reason-error`}
              >
                {t("error")}
              </p>
            )}
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="h-touch md:h-10"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              className="h-touch md:h-10"
              disabled={pending}
              onClick={() => {
                if (!reason) return setMissing(true);
                onConfirm(reason);
              }}
            >
              {pending ? tr("saving") : t("submit")}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ReadOnlyReport({
  view,
  attendanceHref,
}: {
  view: LessonReportView;
  attendanceHref?: string;
}) {
  const t = useTranslations("lessonReport");
  const reason = view.readOnlyReason;
  const note =
    reason === "closed"
      ? t("readOnly.closed", at(view.window.lastEditAt))
      : reason === "role"
        ? t("readOnly.role")
        : reason === "replaced"
          ? t("readOnly.replaced")
          : reason === "cancelled"
            ? t("readOnly.cancelled")
            : reason === "not_taught"
              ? t("readOnly.notTaught")
              : null;
  const f = view.form;
  const saved = view.version !== null;
  return (
    <div className="flex flex-col gap-4" data-testid="lesson-report-read-only">
      {note && (
        <div
          className="flex flex-col gap-2 rounded-md bg-muted p-3 text-sm"
          role="status"
          data-testid="lesson-report-read-only-note"
        >
          <p>{note}</p>
          {reason === "not_taught" && attendanceHref && (
            <Button
              asChild
              variant="outline"
              className="h-touch self-start md:h-10"
            >
              <a href={attendanceHref}>{t("attendanceLink")}</a>
            </Button>
          )}
        </div>
      )}
      {!saved ? (
        reason !== "not_taught" && (
          <p
            className="text-sm text-muted-foreground"
            data-testid="lesson-report-none"
          >
            {t("readOnly.none")}
          </p>
        )
      ) : (
        <>
          {view.lesson && <LessonHeading view={view} />}
          <dl className="flex flex-col gap-3 text-sm">
            <ReadField label={t("topic")} value={f.topic} />
            {CONTENT_PARTS.map(
              (p) =>
                f.content[p] &&
                !f.notCovered.includes(p) && (
                  <ReadField
                    key={p}
                    label={t(`part.${p}`)}
                    value={f.content[p]!}
                  />
                ),
            )}
            <ReadField
              label={t("coverage.label")}
              value={t(`coverage.${f.coverage}`)}
            />
            {f.coverage === "partial" && (
              <ReadField
                label={t("notCovered")}
                value={[
                  ...f.notCovered.map(
                    (p) => `${t(`part.${p}`)}: ${f.content[p] ?? ""}`,
                  ),
                  f.carryOverNote ?? "",
                ]
                  .filter(Boolean)
                  .join("\n")}
              />
            )}
            {f.materials.length > 0 && (
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">{t("materials")}</dt>
                <dd>
                  <ul className="flex flex-col gap-1">
                    {f.materials.map((m, i) => (
                      <li key={i}>
                        <a
                          href={m.url}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className="inline-flex min-h-touch items-center gap-1 break-all text-primary underline md:min-h-0"
                        >
                          {m.label || m.url}
                          <ExternalLinkIcon aria-hidden className="size-3.5" />
                        </a>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
            <ReadOnlyExercises view={view} />
            {f.teacherNote && (
              <ReadField label={t("teacherNote")} value={f.teacherNote} />
            )}
            {view.savedAt && (
              <p className="text-xs text-muted-foreground">
                {t("lastSaved", at(view.savedAt))}
              </p>
            )}
          </dl>
        </>
      )}
    </div>
  );
}

function ReadField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words whitespace-pre-line">{value}</dd>
    </div>
  );
}

/** Exercises of the report (#93): planned ones pre-ticked, edit, add, due date (default: the next session's day). */
function ExercisesEditor({
  rows,
  sessionDay,
  defaultDueDate,
  fieldError,
  ids,
  onChange,
}: {
  rows: ExerciseRow[];
  sessionDay: string;
  defaultDueDate: string | null;
  fieldError: (path: string) => string | null;
  ids: string;
  onChange: (rows: ExerciseRow[]) => void;
}) {
  const t = useTranslations("lessonReport.exercises");
  const set = (i: number, patch: Partial<ExerciseRow>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const field = (
    i: number,
    name: "title" | "instructions" | "link" | "dueDate",
    label: string,
    input: (aria: Record<string, string | boolean>) => ReactNode,
    hint?: string,
  ) => {
    const path = `exercises.${i}.${name}`;
    const err = fieldError(path);
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-${path}`} className="font-normal">
          {label}
        </Label>
        {input(
          err
            ? {
                "aria-invalid": true,
                "aria-describedby": `${ids}-${path}-error`,
              }
            : hint
              ? { "aria-describedby": `${ids}-${path}-hint` }
              : {},
        )}
        {hint && !err && (
          <p
            id={`${ids}-${path}-hint`}
            className="text-xs text-muted-foreground"
          >
            {hint}
          </p>
        )}
        {err && (
          <p id={`${ids}-${path}-error`} className="text-xs text-destructive">
            {err}
          </p>
        )}
      </div>
    );
  };
  return (
    <fieldset
      className="flex flex-col gap-3"
      data-testid="lesson-report-exercises"
    >
      <legend className="mb-1 text-sm font-medium">{t("title")}</legend>
      {rows.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      )}
      {rows.map((r, i) => (
        <div
          key={r.key}
          className={cn(
            "flex flex-col gap-3 rounded-md border p-3",
            !r.ticked && "bg-muted/40",
          )}
          data-exercise-row={i}
        >
          <div className="flex items-start justify-between gap-2">
            <label className="flex min-h-touch flex-1 items-center gap-3">
              <input
                type="checkbox"
                className="size-5 shrink-0"
                checked={r.ticked}
                onChange={(e) => set(i, { ticked: e.target.checked })}
              />
              <span className="min-w-0 font-medium break-words">
                {r.title.trim() || t("untitled")}
              </span>
            </label>
            {r.added && (
              <Button
                type="button"
                variant="ghost"
                className="h-touch md:h-10"
                aria-label={t("remove", { title: r.title || t("untitled") })}
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                <Trash2Icon aria-hidden />
              </Button>
            )}
          </div>
          {r.ticked && (
            <div className="flex flex-col gap-3 md:grid md:grid-cols-2">
              {field(i, "title", t("exerciseTitle"), (aria) => (
                <Input
                  id={`${ids}-exercises.${i}.title`}
                  value={r.title}
                  maxLength={200}
                  className="h-touch md:h-10"
                  onChange={(e) => set(i, { title: e.target.value })}
                  {...aria}
                />
              ))}
              {field(
                i,
                "dueDate",
                t("dueDate"),
                (aria) => (
                  <DateInput
                    id={`${ids}-exercises.${i}.dueDate`}
                    value={r.dueDate}
                    min={sessionDay}
                    className="h-touch md:h-10"
                    onValueChange={(v) => set(i, { dueDate: v })}
                    {...aria}
                  />
                ),
                defaultDueDate ? undefined : t("noNextSession"),
              )}
              <div className="md:col-span-2">
                {field(i, "instructions", t("instructions"), (aria) => (
                  <Input
                    id={`${ids}-exercises.${i}.instructions`}
                    value={r.instructions}
                    maxLength={MAX_EXERCISE_INSTRUCTIONS}
                    className="h-touch md:h-10"
                    onChange={(e) => set(i, { instructions: e.target.value })}
                    {...aria}
                  />
                ))}
              </div>
              <div className="md:col-span-2">
                {field(i, "link", t("link"), (aria) => (
                  <Input
                    id={`${ids}-exercises.${i}.link`}
                    value={r.link}
                    maxLength={500}
                    inputMode="url"
                    placeholder="https://"
                    className="h-touch md:h-10"
                    onChange={(e) => set(i, { link: e.target.value })}
                    {...aria}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      ))}
      {rows.length < MAX_REPORT_EXERCISES && (
        <Button
          type="button"
          variant="outline"
          className="h-touch self-start md:h-10"
          onClick={() =>
            onChange([
              ...rows,
              {
                key: `added-${++nextKey}`,
                id: null,
                title: "",
                instructions: "",
                link: "",
                dueDate: defaultDueDate ?? "",
                ticked: true,
                added: true,
              },
            ])
          }
        >
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
      )}
    </fieldset>
  );
}

function ReadOnlyExercises({ view }: { view: LessonReportView }) {
  const t = useTranslations("lessonReport.exercises");
  const list = view.exercises.filter((e) => e.ticked);
  if (list.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1"
      data-testid="lesson-report-exercises-read"
    >
      <dt className="text-muted-foreground">{t("title")}</dt>
      <dd>
        <ul className="flex flex-col gap-2">
          {list.map((e, i) => (
            <li
              key={e.id ?? i}
              className="flex flex-col gap-0.5 rounded-md border p-2"
            >
              <span className="font-medium break-words">{e.title}</span>
              {e.instructions && (
                <span className="break-words text-muted-foreground">
                  {e.instructions}
                </span>
              )}
              {e.link && (
                <a
                  href={e.link}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex min-h-touch items-center gap-1 break-all text-primary underline md:min-h-0"
                >
                  {e.link}
                  <ExternalLinkIcon aria-hidden className="size-3.5" />
                </a>
              )}
              <span className="text-sm sm:text-xs tabular-nums">
                {t("due", { date: formatDate(e.dueDate) })}
              </span>
            </li>
          ))}
        </ul>
      </dd>
    </div>
  );
}
