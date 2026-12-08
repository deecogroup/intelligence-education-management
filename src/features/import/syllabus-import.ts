// Syllabus import (issue #91): the check, commit and undo steps for a job of kind "syllabus".
// Same wizard, job tracking and all-or-nothing commit as the other kinds (#27, #28, #31); the
// rows are lessons of the job's course (chosen at upload). Who may run it follows the syllabus
// editor (#90, defaults row 30, 0024): the owner, or a branch manager for a course offered only
// at their branches with no class elsewhere. The database refuses everyone else too (0025).
//
// Commit order (one transaction): lock the job, check again against the stored file, check the
// mode against the course's lessons now, store the mode, set the job committed (the database
// stamps who and when), write the lessons (repository.commitSyllabus), row outcomes, summary,
// audit. Undo: app_import_used_records answers what blocks it (any later change to the
// syllabus or its lessons, a taught session, a lesson report); then the lessons go and the
// replaced ones come back.
import type { SyllabusImportMode } from "@/db/schema";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import type { CheckSummary } from "./check";
import type { SheetRow } from "./parse";
import type { CommitCounts, ImportJob, JobSummary, RowOutcome, SyllabusCourse } from "./repository";
import { allRows, readJobFile, rowView, toStoredRow, type CheckFailure, type ImportDeps } from "./service";
import { MAX_LESSONS } from "@/features/syllabus/schema";
import { checkSyllabusRows, lessonFromData, lessonOrder, summarizeSyllabus } from "./syllabus-check";

/**
 * Throws ForbiddenError (403, audited) unless the user may edit the course's syllabus; null
 * when the course does not exist or is not visible (404).
 */
export async function authorizeSyllabusCourse(deps: ImportDeps, ctx: PermissionContext, courseId: string): Promise<SyllabusCourse | null> {
  const entity = { type: "course" as const, id: courseId };
  authorize(ctx, "write", "courses", null, { entity });
  const course = await deps.repo.syllabusCourse(ctx.tenantId, courseId, { classOutside: ctx.role === "branch_manager" });
  if (!course) return null;
  if (ctx.role !== "owner" && (course.branchIds.length === 0 || course.classOutside)) {
    throw new ForbiddenError({ ctx, action: "write", resource: "courses", reason: "branch", entity });
  }
  for (const b of course.branchIds) authorize(ctx, "write", "courses", b, { entity });
  return course;
}

/** Step 3 for a syllabus job: stores one import_row per lesson row and the summary. */
export async function runSyllabusCheck(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob,
  rows: readonly SheetRow[],
): Promise<{ ok: true; summary: CheckSummary; notSaved: [] } | CheckFailure> {
  const checked = checkSyllabusRows(rows, job.mapping!);
  await deps.repo.replaceRows(job, checked.map(toStoredRow));
  const counts = await deps.repo.syllabusLessonCounts(ctx.tenantId, job.courseId!);
  const summary = summarizeSyllabus(checked, { existingLessons: counts.existing, taughtLessons: counts.taught });
  if (!(await deps.repo.setJobChecked(ctx.tenantId, job.id, summary))) return { ok: false, status: 409, reason: "notEditable" };
  await deps.audit({
    action: "import.checked",
    jobId: job.id,
    branchId: job.branchId,
    metadata: { ready: summary.ready, warning: summary.warning, error: summary.error, duplicate: summary.duplicate, crossBranchMatches: 0, lookups: 0 },
  });
  return { ok: true, summary, notSaved: [] };
}

/** Recounts after a row choice, with the course's lessons now. */
export async function syllabusSummary(deps: ImportDeps, ctx: PermissionContext, job: ImportJob, rows: Parameters<typeof summarizeSyllabus>[0]) {
  const counts = await deps.repo.syllabusLessonCounts(ctx.tenantId, job.courseId!);
  return summarizeSyllabus(rows, { existingLessons: counts.existing, taughtLessons: counts.taught });
}

const signature = (r: { problems: { code: string; level: string; field?: string; otherRow?: number }[]; data: Record<string, unknown> }) =>
  JSON.stringify([
    r.problems.map((p) => [p.code, p.level, p.field ?? "", p.otherRow ?? ""].join(":")).sort(),
    ["lessonNumber", "lessonTitle", "lessonVocabulary", "lessonGrammar", "lessonSkills", "lessonMaterials", "lessonExercises"].map((k) => r.data[k] ?? null),
  ]);

export type SyllabusCommitResult =
  | { ok: true; counts: CommitCounts }
  | CheckFailure
  | { ok: false; status: 409; reason: "checkChanged" | "lessonsTaught" }
  | { ok: false; status: 422; reason: "blocking" | "nothingToImport" | "modeRequired" | "tooManyLessons" };

/**
 * Step 4 for a syllabus job, called by commitImport() once the job is locked. `mode` is the
 * user's choice (AC3): required when the course already has lessons; replace only while none
 * of them is linked to a taught session or a lesson report.
 */
export async function commitSyllabusImport(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob & { summary: JobSummary },
  mode: SyllabusImportMode | undefined,
  /** Thrown (rolling the transaction back) when something changed after the first write. */
  conflict: () => Error,
): Promise<SyllabusCommitResult> {
  if (!(await authorizeSyllabusCourse(deps, ctx, job.courseId!))) return { ok: false, status: 404 };
  const stored = await allRows(deps, ctx, job.id);
  if (stored.some((r) => r.action === null)) return { ok: false, status: 422, reason: "blocking" };
  const toImport = stored.filter((r) => r.action === "create");
  if (toImport.length === 0) return { ok: false, status: 422, reason: "nothingToImport" };
  for (const r of toImport) {
    if (!rowView(r, ctx.branchIds, job.kind).actions.includes("create")) return { ok: false, status: 409, reason: "checkChanged" };
  }

  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const fresh = new Map(checkSyllabusRows(file.rows, job.mapping!).map((r) => [r.rowNumber, r]));
  if (fresh.size !== stored.length) return { ok: false, status: 409, reason: "checkChanged" };
  for (const r of stored) {
    const now = fresh.get(r.rowNumber);
    if (!now || signature(now) !== signature(r)) return { ok: false, status: 409, reason: "checkChanged" };
  }

  // The course's lessons as they are now. A session marked taught after this count is caught by
  // the foreign key when a replaced lesson is deleted (23503, rolled back; the commit route
  // answers import.lessons_taught). With no lessons yet, either mode appends.
  const counts = await deps.repo.syllabusLessonCounts(ctx.tenantId, job.courseId!);
  const chosen = counts.existing === 0 ? "append" : mode;
  if (!chosen) return { ok: false, status: 422, reason: "modeRequired" };
  if (chosen === "replace" && counts.taught > 0) return { ok: false, status: 409, reason: "lessonsTaught" };
  // The editor saves at most MAX_LESSONS lessons (#90): an import must leave a syllabus it can save.
  if ((chosen === "append" ? counts.existing : 0) + toImport.length > MAX_LESSONS) {
    return { ok: false, status: 422, reason: "tooManyLessons" };
  }

  // From here on everything is written; any failure rolls the whole transaction back.
  if (!(await deps.repo.setSyllabusMode(ctx.tenantId, job.id, chosen))) return { ok: false, status: 409, reason: "notEditable" };
  if (!(await deps.repo.setJobCommitted(ctx.tenantId, job.id))) throw conflict();
  const ordered = lessonOrder(toImport);
  const written = await deps.repo.commitSyllabus(
    job,
    chosen,
    ordered.map((r) => ({ rowNumber: r.rowNumber, ...lessonFromData(r.data) })),
  );
  const idByRow = new Map(written.created.map((c) => [c.rowNumber, c.id]));
  const outcomes: RowOutcome[] = stored.map((r) =>
    r.action === "create"
      ? { rowNumber: r.rowNumber, status: "imported", studentId: null, guardianId: null, syllabusLessonId: idByRow.get(r.rowNumber)!, undoData: { createdLesson: true } }
      : { rowNumber: r.rowNumber, status: "skipped", studentId: null, guardianId: null, undoData: null },
  );
  await deps.repo.writeRowOutcomes(ctx.tenantId, job.id, outcomes);

  const result: CommitCounts = {
    created: written.created.length,
    filled: 0,
    skipped: stored.length - toImport.length,
    familiesCreated: 0,
    familiesReused: 0,
    lessonsCreated: written.created.length,
    lessonsRemoved: written.removed,
    syllabusMode: chosen,
  };
  await deps.repo.setCommitSummary(ctx.tenantId, job.id, { ...job.summary, committed: result });
  await deps.audit({
    action: "import.committed",
    jobId: job.id,
    branchId: job.branchId,
    metadata: {
      created: result.created,
      filled: 0,
      skipped: result.skipped,
      familiesCreated: 0,
      familiesReused: 0,
      lookups: 0,
      kind: "syllabus",
      lessonsCreated: written.created.length,
      lessonsRemoved: written.removed,
      syllabusMode: chosen,
      courseId: job.courseId!,
      upcomingUpdatedCount: written.relinked,
    },
  });
  return { ok: true, counts: result };
}
