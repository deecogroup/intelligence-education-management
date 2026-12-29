"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ImportKind } from "@/db/schema";
import type { CheckSummary, RowAction } from "@/features/import/check";
import { describeProblem } from "@/features/import/problem-text";
import type { ImportFieldKey } from "@/features/import/fields";
import type { CommitCounts } from "@/features/import/repository";
import type { RowView } from "@/features/import/service";
import { MAX_LESSONS } from "@/features/syllabus/schema";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkErrorText, type StepErrorText } from "@/features/import/step-errors";
import { ConfirmStep, ResultStep } from "./commit-step";
import { ClassRow, RoomRow, TeacherRow, type ChooseBody } from "./schedule-rows";
import { useImportErrorText } from "./use-error-text";

type Filter = "problems" | "all";

/** A failed answer of the check, rows or row action API, with the text to show for it. */
class StepFailure extends Error {
  constructor(readonly text: StepErrorText) {
    super("import check step failed");
  }
}

async function failureOf(res: Response): Promise<StepFailure> {
  return new StepFailure(checkErrorText(res.status, await res.json().catch(() => null)));
}
const RESULT_BADGE = { ready: "success", warning: "warning", error: "destructive" } as const;
const NO_ACTION = "__none";

// Import wizard step 3 (#27): run the check, show the summary and every row's result, let
// staff choose skip / create / fill per row, and download the error file. Desktop-first; rows
// are stacked cards below the sm breakpoint so it stays usable at 375 px.
export function CheckStep({
  jobId,
  kind,
  course,
  customFieldLabels = {},
  totalRows,
  branchNames,
  branchName,
  onBack,
  onRestart,
}: {
  jobId: string;
  kind: ImportKind;
  /** Syllabus imports (#91): the course whose syllabus the lessons go to. */
  course?: { id: string; name: string };
  /** The center's own student fields by key, to name a problem of one (#172). */
  customFieldLabels?: Record<string, string>;
  totalRows: number;
  branchNames: Record<string, string>;
  /** The job's branch, where the students will be saved. */
  branchName: string;
  onBack: () => void;
  onRestart: () => void;
}) {
  const t = useTranslations("import");
  const errorText = useImportErrorText();
  const ids = useId();
  const [running, setRunning] = useState(true);
  // What went wrong: a known error code shows its own text (#70), anything else checkFailed.
  const [failed, setFailed] = useState<StepErrorText | null>(null);
  const fail = (e: unknown) => setFailed(e instanceof StepFailure ? e.text : "fallback");
  const [summary, setSummary] = useState<CheckSummary | null>(null);
  const [notSaved, setNotSaved] = useState<ImportFieldKey[]>([]);
  const [phase, setPhase] = useState<"check" | "confirm" | "result">("check");
  const [counts, setCounts] = useState<CommitCounts | null>(null);
  // Teacher and room files are short and every row says what will happen, so they start on all rows (#177).
  const [filter, setFilter] = useState<Filter>(kind === "teachers" || kind === "rooms" ? "all" : "problems");
  // Classes (#177): after a class is skipped the clashes between the classes of the file are stale until the check runs again.
  const [skippedClass, setSkippedClass] = useState(false);
  // The filter a new check keeps (run() is created once, so it reads the current one from here).
  const filterRef = useRef<Filter>(kind === "teachers" || kind === "rooms" ? "all" : "problems");
  const [rowBusy, setRowBusy] = useState(false);
  const [rows, setRows] = useState<RowView[]>([]);
  const [nextAfter, setNextAfter] = useState<number | null>(null);
  const base = `/api/import/jobs/${encodeURIComponent(jobId)}`;

  const loadRows = useCallback(
    async (f: Filter, after: number, append: boolean) => {
      const res = await fetch(`${base}/rows?filter=${f}&after=${after}&limit=50`);
      if (!res.ok) throw await failureOf(res);
      const body = (await res.json()) as { items: RowView[]; nextAfter: number | null };
      setRows((prev) => (append ? [...prev, ...body.items] : body.items));
      setNextAfter(body.nextAfter);
    },
    [base],
  );

  // Starts the check; `running` is already true for the first run (initial state).
  const run = useCallback(async () => {
    try {
      const res = await fetch(`${base}/check`, { method: "POST" });
      if (!res.ok) throw await failureOf(res);
      const body = (await res.json()) as { summary: CheckSummary; notSaved: ImportFieldKey[] };
      setSummary(body.summary);
      setNotSaved(body.notSaved);
      await loadRows(filterRef.current, 0, false);
    } catch (e) {
      fail(e);
    } finally {
      setRunning(false);
    }
  }, [base, loadRows]);

  useEffect(() => {
    const started = setTimeout(() => void run(), 0);
    return () => clearTimeout(started);
  }, [run]);

  function rerun() {
    setRunning(true);
    setFailed(null);
    setSkippedClass(false);
    void run();
  }

  async function changeFilter(f: Filter) {
    setFilter(f);
    filterRef.current = f;
    try {
      await loadRows(f, 0, false);
    } catch (e) {
      fail(e);
    }
  }

  async function choose(rowNumber: number, body: ChooseBody) {
    setRowBusy(true);
    try {
      const res = await fetch(`${base}/rows/${rowNumber}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) return fail(await failureOf(res));
      setFailed(null);
      setSummary(((await res.json()) as { summary: CheckSummary }).summary);
      // Fixes to a class (slots, teacher, schedule later) check the whole file again, and a skipped class skips its students:
      // read the rows again. A plain choice changes only its own row.
      if (kind === "classes" || body.teacherId !== undefined) await loadRows(filter, 0, false);
      else {
        const teacherId = body.action === "link" ? (body.teacherId ?? null) : null;
        setRows((prev) => prev.map((r) => (r.rowNumber === rowNumber ? { ...r, action: body.action, teacherId } : r)));
      }
    } catch (e) {
      fail(e);
    } finally {
      setRowBusy(false);
    }
  }

  const nameOfBranch = (id: string) => branchNames[id] ?? "—";
  const text = (key: string, values?: Record<string, string | number>) => t(key as never, values as never);

  if (phase === "result" && counts) {
    return <ResultStep jobId={jobId} kind={kind} course={course} counts={counts} branchName={branchName} onAnother={onRestart} />;
  }
  if (phase === "confirm" && summary) {
    return (
      <ConfirmStep
        jobId={jobId}
        kind={kind}
        course={course}
        summary={summary}
        notSaved={notSaved}
        branchName={branchName}
        onBack={(recheck) => {
          setPhase("check");
          if (recheck) rerun();
        }}
        onDone={(c) => {
          setCounts(c);
          setPhase("result");
        }}
      />
    );
  }

  const enrolments = kind === "enrolments";
  const payments = kind === "payments";
  const syllabus = kind === "syllabus";
  const teachers = kind === "teachers";
  const rooms = kind === "rooms";
  const classes = kind === "classes";
  // Teacher, room and class files (#177) show cards with their own choices instead of the table.
  const schedule = teachers || rooms || classes;
  const toImport =
    summary === null
      ? 0
      : teachers || rooms
        ? (summary.places?.toCreate ?? 0) + (summary.places?.toLink ?? 0)
        : classes
          ? (summary.classes?.toCreate ?? 0) + (summary.classes?.placements ?? 0)
          : syllabus
        ? (summary.syllabus?.lessonsToCreate ?? 0)
        : payments
          ? (summary.payments?.toCreate ?? 0)
          : enrolments
          ? (summary.enrolments?.toCreate ?? 0)
          : summary.studentsToCreate + summary.studentsToFill;
  const nothingToImport = summary !== null && toImport === 0;
  const summaryItems: readonly (readonly [string, number | string])[] = !summary
    ? []
    : teachers
      ? [
          ["teachersToCreate", summary.places?.toCreate ?? 0],
          ["teachersToLink", summary.places?.toLink ?? 0],
          ["skipped", summary.skipped],
          ["errors", summary.blocking],
        ]
      : rooms
        ? [
            ["roomsToCreate", summary.places?.toCreate ?? 0],
            ["skipped", summary.skipped],
            ["errors", summary.blocking],
          ]
        : classes
          ? [
              ["classesToCreate", summary.classes?.toCreate ?? 0],
              ["classesExisting", summary.classes?.existing ?? 0],
              ["classesPlacements", summary.classes?.placements ?? 0],
              ["classesLater", summary.classes?.scheduleLater ?? 0],
              ["classesLessons", summary.classes?.lessons ?? 0],
              ["skipped", summary.skipped],
              ["errors", summary.blocking],
            ]
    : syllabus
      ? [
          ["lessonsToCreate", summary.syllabus?.lessonsToCreate ?? 0],
          ["existingLessons", summary.syllabus?.existingLessons ?? 0],
          ["taughtLessons", summary.syllabus?.taughtLessons ?? 0],
          ["skipped", summary.skipped],
          ["errors", summary.blocking],
        ]
      : payments
      ? [
          ["paymentsToCreate", summary.payments?.toCreate ?? 0],
          ["paymentsTotal", formatVnd(summary.payments?.totalVnd ?? 0)],
          ["paymentsEnrolments", summary.payments?.enrolments ?? 0],
          ["paymentsUnknownMethod", summary.payments?.unknownMethod ?? 0],
          ["paymentsOverpaid", summary.payments?.overpaid ?? 0],
          ["skipped", summary.skipped],
          ["errors", summary.blocking],
        ]
      : enrolments
      ? [
          ["enrolmentsToCreate", summary.enrolments?.toCreate ?? 0],
          ["current", summary.enrolments?.current ?? 0],
          ["finished", summary.enrolments?.finished ?? 0],
          ["studentsToEnrol", summary.enrolments?.studentsToEnrol ?? 0],
          ["pricesUnknown", summary.enrolments?.pricesUnknown ?? 0],
          ["skipped", summary.skipped],
          ["errors", summary.blocking],
        ]
      : [
          ["studentsToCreate", summary.studentsToCreate],
          ["studentsToFill", summary.studentsToFill],
          ["guardiansToCreate", summary.guardiansToCreate],
          ["siblingsLinked", summary.siblingsLinked],
          ["skipped", summary.skipped],
          ["errors", summary.blocking],
        ];
  const unknownCourses = summary?.enrolments?.unknownCourses ?? [];
  const columns = syllabus
    ? (["row", "lessonNumber", "lessonTitle", "result", "problems", "action"] as const)
    : enrolments || payments
      ? (["row", "student", "course", "result", "problems", "action"] as const)
      : (["row", "student", "parentPhone", "result", "problems", "action"] as const);
  const grid = syllabus
    ? "sm:grid-cols-[4rem_5rem_1fr_7rem_2fr_14rem]"
    : enrolments || payments
      ? "sm:grid-cols-[4rem_1fr_10rem_7rem_2fr_14rem]"
      : "sm:grid-cols-[4rem_1fr_8rem_7rem_2fr_14rem]";
  const canCommit = summary !== null && summary.blocking === 0 && !nothingToImport;

  return (
    <section aria-labelledby={`${ids}-check`} className="flex flex-col gap-4">
      <h2 id={`${ids}-check`} className="text-lg font-medium">{t("steps.check")}</h2>

      {running && (
        <div role="status" className="flex flex-col gap-2">
          <p className="text-sm">{t("check.running", { total: totalRows })}</p>
          <progress className="h-2 w-full" aria-label={t("check.running", { total: totalRows })} />
        </div>
      )}
      {failed !== null && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {errorText(failed, t("errors.checkFailed"))}
        </p>
      )}

      {summary && !running && (
        <>
          <p className="text-sm text-muted-foreground">{t("check.intro")}</p>
          <p className="text-sm">{t("check.counts", { ready: summary.ready, warning: summary.warning, error: summary.error, duplicate: summary.duplicate })}</p>
          <dl
            aria-label={t("check.summary.title")}
            className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${payments || rooms ? "lg:grid-cols-4" : enrolments || classes ? "lg:grid-cols-7" : syllabus ? "lg:grid-cols-5" : teachers ? "lg:grid-cols-4" : "lg:grid-cols-6"}`}
          >
            {summaryItems.map(([key, value]) => (
              <div key={key} className="rounded-md border p-3" data-summary={key}>
                <dt className="text-xs text-muted-foreground">{text(`check.summary.${key}`)}</dt>
                <dd className="text-xl font-semibold tabular-nums break-words">{value}</dd>
              </div>
            ))}
          </dl>
          {syllabus && summary.syllabus && summary.syllabus.lessonsToCreate + summary.syllabus.existingLessons > MAX_LESSONS && (
            <p className="rounded-md border border-warning/40 p-3 text-sm" data-syllabus-over-limit>
              {t("check.summary.overLimit")}
            </p>
          )}
          {unknownCourses.length > 0 && (
            <section aria-labelledby={`${ids}-unknown`} className="rounded-md border border-warning/40 p-3 text-sm" data-unknown-courses>
              <h3 id={`${ids}-unknown`} className="font-medium">{t("check.summary.unknownCourses")}</h3>
              <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 break-words">
                {unknownCourses.map((c) => (
                  <li key={c.name}>{t("check.summary.unknownCourseRows", { name: c.name, rows: c.rows })}</li>
                ))}
              </ul>
              <p className="mt-2 text-muted-foreground">{t("check.summary.unknownCoursesHint")}</p>
            </section>
          )}

          {schedule && summary.blocking > 0 && (
            <p role="alert" className="rounded-md border border-warning/40 p-3 text-sm" data-pending>
              {t(teachers ? "check.teachers.pending" : "check.classes.pending", { count: summary.blocking })}
            </p>
          )}
          {classes && skippedClass && (
            <div role="status" className="flex flex-col gap-2 rounded-md border border-warning/40 p-3 text-sm" data-recheck>
              <p className="font-medium">{t("check.classes.recheckTitle")}</p>
              <p className="text-muted-foreground">{t("check.classes.recheckHint")}</p>
              <Button type="button" variant="outline" className="self-start" onClick={rerun}>
                {t("check.classes.recheck")}
              </Button>
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex flex-col gap-2 sm:w-64">
              <Label htmlFor={`${ids}-filter`}>{t("check.filter.label")}</Label>
              <Select value={filter} onValueChange={(v) => void changeFilter(v as Filter)}>
                <SelectTrigger id={`${ids}-filter`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="problems">{t("check.filter.problems")}</SelectItem>
                  <SelectItem value="all">{t("check.filter.all")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button asChild variant="outline">
              <a href={`${base}/error-file`} download>
                {t("check.downloadErrors")}
              </a>
            </Button>
          </div>

          {schedule ? (
            <div role="table" aria-label={t("check.table.caption")} className="flex flex-col gap-2">
              {rows.length === 0 && <p className="p-3 text-sm text-muted-foreground">{t("check.table.empty")}</p>}
              {rows.map((r) =>
                teachers ? (
                  <TeacherRow key={r.rowNumber} row={r} kind="teachers" choose={choose} busy={rowBusy} branchName={nameOfBranch} />
                ) : rooms ? (
                  <RoomRow key={r.rowNumber} row={r} kind="rooms" choose={choose} busy={rowBusy} branchName={nameOfBranch} />
                ) : (
                  <ClassRow key={`${r.rowNumber}-${JSON.stringify(r.corrections ?? null)}`} row={r} kind="classes" choose={choose} busy={rowBusy} branchName={nameOfBranch} onSkippedClass={() => setSkippedClass(true)} />
                ),
              )}
            </div>
          ) : (
          <div role="table" aria-label={t("check.table.caption")} className="flex flex-col divide-y rounded-md border">
              <div role="row" className={`hidden gap-3 bg-muted/50 p-3 text-xs font-medium sm:grid ${grid}`}>
                {columns.map((h) => (
                  <span key={h} role="columnheader">{t(`check.table.${h}`)}</span>
                ))}
              </div>
              {rows.length === 0 && <p className="p-3 text-sm text-muted-foreground">{t("check.table.empty")}</p>}
              {rows.map((r) => (
                <div
                  key={r.rowNumber}
                  role="row"
                  data-row={r.rowNumber}
                  className={`grid grid-cols-1 gap-2 p-3 text-sm sm:items-start sm:gap-3 ${grid}`}
                >
                  <span role="cell" className="font-medium tabular-nums">
                    <span className="sm:hidden">{t("check.table.row")} </span>
                    {r.rowNumber}
                  </span>
                  {syllabus ? (
                    <span role="cell" className="tabular-nums">
                      <span className="text-xs text-muted-foreground sm:hidden">{t("check.table.lessonNumber")} </span>
                      {r.lessonNumber ?? "—"}
                    </span>
                  ) : (
                    <span role="cell" className="break-words">
                      {r.studentFullName ?? "—"}
                      {(enrolments || payments) && r.studentCode ? <span className="block text-xs text-muted-foreground tabular-nums">{r.studentCode}</span> : null}
                    </span>
                  )}
                  {syllabus ? (
                    <span role="cell" className="break-words">{r.lessonTitle ?? "—"}</span>
                  ) : payments ? (
                    <span role="cell" className="break-words">
                      {r.courseName ?? "—"}
                      {r.paidOn || r.amountVnd ? (
                        <span className="block text-xs text-muted-foreground tabular-nums">
                          {[r.paidOn ? formatDate(r.paidOn) : null, r.amountVnd ? formatVnd(r.amountVnd) : null].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                    </span>
                  ) : enrolments ? (
                    <span role="cell" className="break-words">{r.courseName ?? "—"}</span>
                  ) : (
                    <span role="cell" className="tabular-nums">{r.parentPhone ?? "—"}</span>
                  )}
                  <span role="cell">
                    <Badge variant={RESULT_BADGE[r.result]}>{t(`check.result.${r.result}`)}</Badge>
                  </span>
                  <ul role="cell" className="flex list-disc flex-col gap-1 pl-4 break-words">
                    {r.problems.map((p, i) => (
                      <li key={i}>{describeProblem(text, p, nameOfBranch, kind, (key) => customFieldLabels[key] ?? null)}</li>
                    ))}
                  </ul>
                  <span role="cell">
                    <Select
                      value={r.action ?? NO_ACTION}
                      onValueChange={(v) => v !== NO_ACTION && void choose(r.rowNumber, { action: v as RowAction })}
                    >
                      <SelectTrigger aria-label={t("check.action.label", { row: r.rowNumber })}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {r.action === null && (
                          <SelectItem value={NO_ACTION} disabled>
                            {t("check.action.none")}
                          </SelectItem>
                        )}
                        {r.actions.map((a) => (
                          <SelectItem key={a} value={a}>
                            {t(`check.action.${a}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </span>
                </div>
              ))}
            </div>
          )}
          {nextAfter !== null && (
            <Button type="button" variant="outline" className="self-center" onClick={() => void loadRows(filter, nextAfter, true).catch(fail)}>
              {t("check.table.more")}
            </Button>
          )}

          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground" id={`${ids}-commit-hint`}>
              {summary.blocking > 0
                ? t("check.commitBlocked", { count: summary.blocking })
                : nothingToImport
                  ? t("check.nothingToImport")
                  : t("check.commitReady")}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              {/* Disabled while any error row is not skipped; the server checks again (#28). */}
              <Button
                type="button"
                size="lg"
                disabled={!canCommit}
                aria-describedby={`${ids}-commit-hint`}
                onClick={() => setPhase("confirm")}
              >
                {t("check.commit")}
              </Button>
              <Button type="button" size="lg" variant="outline" onClick={rerun}>
                {t("check.rerun")}
              </Button>
              <Button type="button" size="lg" variant="outline" onClick={onBack}>
                {t("check.backToMap")}
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
