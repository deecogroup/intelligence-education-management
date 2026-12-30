// Import commit (issue #28): saves a checked job's students, parents and sibling links in the
// request's one transaction, all or nothing. Order (docs/specs/architecture.md, "Migrated:
// import commit"): lock the job, check again that nothing changed since the check, set the job
// committed (the database stamps who and when), then students, guardians, links, filled
// fields, row outcomes, summary and audit.
//
// Rules (docs/decisions/defaults.md):
// - Row 16: existing students are never overwritten; "fill" only fills their empty fields.
// - Row 19: a code in the file is kept (the check already refused clashes); others are
//   generated per tenant by app_next_student_codes().
// - Row 27: importing never records consent and never creates a portal account.
// - Status (AC2, defaults row 44): "left" when the file says so, with leaving reason "other"
//   (no leaving reason or leaving date column yet); otherwise "lead", because "enrolled" needs
//   a current course and enrolments are imported by a later story.
import type { SyllabusImportMode } from "@/db/schema";
import type { CustomFieldValue } from "@/db/schema";
import type { ImportFillableField } from "@/lib/audit/actions";
import { isCustomTarget } from "./mapping";
import type { PermissionContext } from "@/lib/permissions/map";
import { authorizeImportAnywhere, authorizeImportKind } from "./rights";
import { checkRows, checkValues, type ExistingMatch, type Problem } from "./check";
import { commitClassImport, type ClassOverride } from "./class-import";
import { commitEnrolmentImport } from "./enrolment-import";
import { commitPaymentImport } from "./payment-import";
import { commitPlaceImport } from "./place-import";
import { commitSyllabusImport } from "./syllabus-import";
import type { ImportFieldKey } from "./fields";
import type { CommitCounts, CommittedRow, FillValues, ImportJob, JobSummary, NewImportedStudent, RowOutcome, StoredRow } from "./repository";
import {
  allRows,
  chunks,
  dateIn,
  importCustomFields,
  jobForCheck,
  readJobFile,
  rowView,
  type CheckFailure,
  type ImportDeps,
} from "./service";

/** Which file field fills which student column (also the audit's field names). */
const FILL_FIELDS: readonly [ImportFieldKey, ImportFillableField][] = [
  ["dateOfBirth", "dateOfBirth"],
  ["school", "school"],
  ["schoolGrade", "grade"],
  ["level", "level"],
  ["learningGoal", "learningGoal"],
  ["studentPhone", "phone"],
];

export type CommitFailure =
  | CheckFailure
  | { ok: false; status: 409; reason: "checkChanged" | "lessonsTaught" }
  | { ok: false; status: 422; reason: "blocking" | "nothingToImport" | "modeRequired" | "tooManyLessons" | "reasonRequired" };

export type CommitResult = { ok: true; counts: CommitCounts } | CommitFailure;

export type CommitLabels = {
  /** Name for a new parent when the file has none, e.g. "Phụ huynh của <student>". */
  guardianFallbackName: (studentFullName: string) => string;
};

/** What a row's problems mean for the commit, without ids that depend on who is looking. */
function signature(problems: readonly Problem[]): string {
  // A field of the center's own removed between the check and the save drops its values; it never fails the file (#172).
  return problems
    .filter((p) => p.customField === undefined)
    .map((p) => [p.code, p.level, p.field ?? "", p.otherRow ?? "", p.studentCode ?? "", p.branchId ?? ""].join(":"))
    .sort()
    .join("|");
}

/**
 * Commits a checked job (step 4). Returns 409 "checkChanged" when the file or the center's
 * records changed since the check (another import, a new student, a code taken), so staff
 * check again instead of saving against a stale result.
 */
export async function commitImport(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string; syllabusMode?: SyllabusImportMode; classOverride?: ClassOverride },
  labels: CommitLabels,
): Promise<CommitResult> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: true });
  if (!found.ok) return found;
  // A second commit of the same job waits here, then sees it committed.
  const job = await deps.repo.lockJob(ctx.tenantId, input.jobId);
  if (!job) return { ok: false, status: 404 };
  if (job.status !== "validated" || !job.mapping || !job.summary) return { ok: false, status: 409, reason: "checkFirst" };
  if (job.kind === "enrolments") return commitEnrolmentImport(deps, ctx, { ...job, summary: job.summary }, () => new CommitConflict());
  if (job.kind === "payments") return commitPaymentImport(deps, ctx, { ...job, summary: job.summary });
  if (job.kind === "teachers" || job.kind === "rooms") return commitPlaceImport(deps, ctx, { ...job, summary: job.summary }, () => new CommitConflict());
  if (job.kind === "classes") return commitClassImport(deps, ctx, { ...job, summary: job.summary }, input.classOverride, () => new CommitConflict());
  if (job.kind === "syllabus") {
    return commitSyllabusImport(deps, ctx, { ...job, summary: job.summary }, input.syllabusMode, () => new CommitConflict());
  }

  const stored = await allRows(deps, ctx, job.id);
  if (stored.some((r) => r.action === null)) return { ok: false, status: 422, reason: "blocking" };
  const toImport = stored.filter((r) => r.action === "create" || r.action === "fill");
  if (toImport.length === 0) return { ok: false, status: 422, reason: "nothingToImport" };

  // Every chosen action must still be allowed for the user committing now: "fill" only for a
  // student in one of their branches, whoever ran the check (#27 review).
  for (const r of toImport) {
    if (!rowView(r, ctx.branchIds).actions.includes(r.action!)) return { ok: false, status: 409, reason: "checkChanged" };
  }

  // One import commit per tenant at a time: a commit cannot see another's uncommitted students,
  // so two overlapping files committed together would both pass the check below (AC9).
  await deps.repo.lockTenantImports(ctx.tenantId);

  // Check again against the stored file and the records as they are now.
  const fresh = await recheck(deps, ctx, job);
  if (!fresh.ok) return fresh;
  const freshByRow = new Map(fresh.rows.map((r) => [r.rowNumber, r]));
  for (const r of stored) {
    const now = freshByRow.get(r.rowNumber);
    if (!now || signature(now.problems) !== signature(r.problems)) return { ok: false, status: 409, reason: "checkChanged" };
  }
  if (freshByRow.size !== stored.length) return { ok: false, status: 409, reason: "checkChanged" };

  // From here on everything is written; any failure rolls the whole transaction back (AC5).
  if (!(await deps.repo.setJobCommitted(ctx.tenantId, job.id))) return { ok: false, status: 409, reason: "notEditable" };

  const creates = toImport.filter((r) => r.action === "create");
  const fills = toImport.filter((r) => r.action === "fill");
  const outcomes: RowOutcome[] = [];

  // Existing students first (empty fields only, one audit entry each, AC4), so the tenant's code
  // counter, locked from the first generated code to the end, is held as briefly as possible.
  let filledCount = 0;
  for (const r of fills) {
    const values: FillValues = {};
    for (const [from, to] of FILL_FIELDS) if (r.data[from]) values[to] = r.data[from];
    const filled = await deps.repo.fillStudent(ctx.tenantId, r.fillStudentId!, values, freshByRow.get(r.rowNumber)?.data.customFields);
    // Not visible any more (moved branch, deleted) since the check: refuse the whole commit.
    if (filled === null) throw new CommitConflict();
    if (filled.length > 0) {
      filledCount++;
      await deps.audit({
        action: "import.student_filled",
        jobId: job.id,
        studentId: r.fillStudentId!,
        branchId: job.branchId,
        // Names only: every one of the center's own fields is "customFields" (once); which ones stays in the undo data.
        metadata: { importJobId: job.id, fields: [...new Set(filled.map((f) => (isCustomTarget(f) ? ("customFields" as const) : f)))] },
      });
    }
    // Undo clears exactly these fields again (they were empty before); `custom:<key>` for the center's own fields.
    outcomes.push({ rowNumber: r.rowNumber, status: "imported", studentId: r.fillStudentId, guardianId: null, undoData: { filled } });
  }

  // Students with a code from the file go in first: app_next_student_codes() skips codes this
  // transaction has already saved, so a generated code never repeats one kept from the file.
  const toNewStudent = (r: StoredRow, code: string): NewImportedStudent => {
    const d = r.data;
    // The values are the ones of the check just made against the fields in use now (a removed field has none).
    const customFields: Record<string, CustomFieldValue> | undefined = freshByRow.get(r.rowNumber)?.data.customFields;
    // Defaults row 44: "left" from the file is kept; every other student starts as a lead until
    // an enrolment exists (enrolled = has a current course, AC2; enrolments are imported by a later story).
    const status = d.studentStatus === "left" ? "left" : "lead";
    return {
      rowNumber: r.rowNumber,
      studentCode: code,
      fullName: d.studentFullName!,
      status,
      leavingReason: status === "left" ? "other" : null,
      dateOfBirth: d.dateOfBirth ?? null,
      school: d.school ?? null,
      grade: d.schoolGrade ?? null,
      level: d.level ?? null,
      learningGoal: d.learningGoal ?? null,
      phone: d.studentPhone ?? null,
      ...(customFields ? { customFields } : {}),
    };
  };
  const withCode = creates.filter((r) => r.data.studentCode);
  const withoutCode = creates.filter((r) => !r.data.studentCode);
  const studentIdByRow = new Map<number, string>();
  const insert = async (students: NewImportedStudent[]) => {
    const created = await deps.repo.insertStudents(job, students);
    students.forEach((st, i) => studentIdByRow.set(st.rowNumber, created[i].id));
  };
  await insert(withCode.map((r) => toNewStudent(r, r.data.studentCode!)));
  const generated = await deps.repo.nextStudentCodes(withoutCode.length);
  await insert(withoutCode.map((r, i) => toNewStudent(r, generated[i])));

  // Parents: one per distinct phone. An existing guardian (any branch) is reused, so a new
  // sibling joins the family already on file; otherwise the first row with the phone names it.
  // Guardian phones are unique per tenant, so each phone maps to one guardian.
  const existingGuardian = new Map(fresh.existing.map((m) => [m.guardianPhone, m.guardianId]));
  const newGuardians = new Map<string, { fullName: string; phone: string; email: string | null }>();
  for (const r of creates) {
    const phone = r.data.parentPhone!;
    if (existingGuardian.has(phone) || newGuardians.has(phone)) continue;
    newGuardians.set(phone, {
      fullName: r.data.parentFullName ?? labels.guardianFallbackName(r.data.studentFullName!),
      phone,
      email: r.data.parentEmail ?? null,
    });
  }
  const insertedGuardians = await deps.repo.insertGuardians(job, [...newGuardians.values()]);
  const newGuardianIds = new Set(insertedGuardians.map((x) => x.id));
  const guardianByPhone = new Map([...existingGuardian, ...insertedGuardians.map((x) => [x.phone, x.id] as const)]);
  const reused = new Set<string>();
  const links = creates.map((r) => {
    const guardianId = guardianByPhone.get(r.data.parentPhone!)!;
    if (!newGuardianIds.has(guardianId)) reused.add(guardianId);
    return { studentId: studentIdByRow.get(r.rowNumber)!, guardianId };
  });
  await deps.repo.linkGuardians(ctx.tenantId, links);

  creates.forEach((r, i) =>
    outcomes.push({
      rowNumber: r.rowNumber,
      status: "imported",
      studentId: studentIdByRow.get(r.rowNumber)!,
      guardianId: links[i].guardianId,
      undoData: { createdStudent: true, createdGuardian: newGuardianIds.has(links[i].guardianId) },
    }),
  );


  for (const r of stored) {
    if (r.action === "skip") outcomes.push({ rowNumber: r.rowNumber, status: "skipped", studentId: null, guardianId: null, undoData: null });
  }
  await deps.repo.writeRowOutcomes(ctx.tenantId, job.id, outcomes);

  const counts: CommitCounts = {
    created: creates.length,
    filled: filledCount,
    skipped: stored.length - toImport.length,
    familiesCreated: insertedGuardians.length,
    familiesReused: reused.size,
  };
  const summary: JobSummary = { ...job.summary, committed: counts };
  await deps.repo.setCommitSummary(ctx.tenantId, job.id, summary);
  await deps.audit({ action: "import.committed", jobId: job.id, branchId: job.branchId, metadata: { ...counts, lookups: fresh.lookups, kind: "students" } });
  return { ok: true, counts };
}

/** Thrown inside the commit to roll it back when a record changed under it. */
export class CommitConflict extends Error {
  constructor() {
    super("import commit conflict");
    this.name = "CommitConflict";
  }
}

async function recheck(deps: ImportDeps, ctx: PermissionContext, job: ImportJob) {
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false as const, status: 409 as const, reason: file.reason };
  const today = dateIn(await deps.repo.tenantTimeZone(ctx.tenantId), deps.now());
  const customFields = await importCustomFields(deps, job.kind);
  const values = file.rows.map((r) => checkValues(r, job.mapping!, today, customFields).data);
  const phones = [...new Set(values.flatMap((d) => (d.parentPhone ? [d.parentPhone] : [])))];
  const codes = [...new Set(values.flatMap((d) => (d.studentCode ? [d.studentCode] : [])))];
  const existing: ExistingMatch[] = [];
  for (const batch of chunks(phones, 1000)) existing.push(...(await deps.repo.matchStudents(batch)));
  const taken = new Set<string>();
  for (const batch of chunks(codes, 1000)) for (const c of await deps.repo.codesTaken(batch)) taken.add(c);
  const rows = checkRows(file.rows, job.mapping!, { today, userBranchIds: ctx.branchIds, existing, takenCodes: taken, customFields });
  return { ok: true as const, rows, existing, lookups: phones.length };
}

/** After a failed commit, in a new transaction: the job shows the failure (AC5). */
export async function markImportFailed(deps: ImportDeps, ctx: PermissionContext, input: { jobId: string }): Promise<void> {
  authorizeImportAnywhere(ctx, "write", { type: "import_job", id: input.jobId });
  // HR is admitted for teacher files only (#177): the job's kind decides, as in every other step.
  const job = await deps.repo.getJob(ctx.tenantId, input.jobId);
  if (job) await authorizeImportKind(deps.repo, ctx, "write", job.kind, job.branchId, { type: "import_job", id: job.id });
  await deps.repo.setJobFailed(ctx.tenantId, input.jobId);
}

export type CommittedResult =
  | { ok: true; counts: CommitCounts; items: CommittedRow[]; nextAfterRow: number | null }
  | CheckFailure;

/** Step 5: what the commit did, and the rows with the students created or filled. */
export async function getImportResult(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string; afterRow: number; limit: number },
): Promise<CommittedResult> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: false });
  if (!found.ok) return found;
  const counts = found.job.summary?.committed;
  if (found.job.status !== "committed" || !counts) return { ok: false, status: 409, reason: "checkFirst" };
  const limit = Math.min(Math.max(input.limit, 1), 200);
  const rows = await deps.repo.listCommittedRows(ctx.tenantId, found.job.id, { afterRow: input.afterRow, limit: limit + 1 });
  const items = rows.slice(0, limit);
  return { ok: true, counts, items, nextAfterRow: rows.length > limit ? items[items.length - 1].rowNumber : null };
}

