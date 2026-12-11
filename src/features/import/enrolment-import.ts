// Enrolment import (issue #30): the check and commit steps for a job of kind "enrolments".
// Same wizard, job tracking and all-or-nothing commit as the student import (#27, #28); rules
// for matching rows are in enrolment-check.ts.
//
// Commit order (one transaction): lock the job and the tenant's imports, check again against
// the stored file and the records as they are now, set the job committed (the database stamps
// who and when), then enrolments, their agreed prices (revision 1; none when the file has no
// price, so the price stays unknown), students set to enrolled, row outcomes, summary, audit.
import { can, type PermissionContext } from "@/lib/permissions/map";
import type { CheckSummary } from "./check";
import { checkEnrolmentRows, enrolmentValues, summarizeEnrolments, type CheckedEnrolmentRow } from "./enrolment-check";
import type { SheetRow } from "./parse";
import type { CommitCounts, ImportJob, JobSummary, LeadUndoData, NewImportedEnrolment, RowOutcome } from "./repository";
import { allRows, chunks, dateIn, readJobFile, rowView, toStoredRow, type CheckFailure, type ImportDeps } from "./service";

async function checkAgainstRecords(deps: ImportDeps, ctx: PermissionContext, job: ImportJob, rows: readonly SheetRow[]) {
  const today = dateIn(await deps.repo.tenantTimeZone(ctx.tenantId), deps.now());
  const values = rows.map((r) => enrolmentValues(r, job.mapping!, today).data);
  const codes = [...new Set(values.flatMap((d) => (d.studentCode ? [d.studentCode] : [])))];
  const phones = [...new Set(values.flatMap((d) => (d.parentPhone ? [d.parentPhone] : [])))];
  const students = [];
  for (const batch of chunks(codes, 1000)) students.push(...(await deps.repo.branchStudents(ctx.tenantId, job.branchId, batch, [])));
  for (const batch of chunks(phones, 1000)) students.push(...(await deps.repo.branchStudents(ctx.tenantId, job.branchId, [], batch)));
  // A student found by code and by phone: one entry, with the phones found.
  const byId = new Map<string, (typeof students)[number]>();
  for (const s of students) {
    const seen = byId.get(s.id);
    byId.set(s.id, seen ? { ...seen, guardianPhones: [...new Set([...seen.guardianPhones, ...s.guardianPhones])] } : s);
  }
  const courses = await deps.repo.activeCourses(ctx.tenantId, job.branchId);
  const existing = [];
  for (const batch of chunks([...byId.keys()], 1000)) existing.push(...(await deps.repo.enrolmentsOf(ctx.tenantId, batch)));
  // Overdue tuition blocks an importer who may not override it (sales); the owner and branch
  // managers of the branch are not flagged (#120, defaults row 143).
  const overdueVnd = can(ctx, "write", "overdue_override", job.branchId) ? undefined : await deps.repo.overdueBlocking(ctx.tenantId, [...byId.keys()]);
  return checkEnrolmentRows(rows, job.mapping!, { today, students: [...byId.values()], courses, existing, overdueVnd });
}

/** Step 3 for an enrolment job: stores one import_row per data row and the summary. */
export async function runEnrolmentCheck(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob,
  rows: readonly SheetRow[],
): Promise<{ ok: true; summary: CheckSummary; notSaved: [] } | CheckFailure> {
  const checked = await checkAgainstRecords(deps, ctx, job, rows);
  await deps.repo.replaceRows(job, checked.map(toStoredRow));
  const summary = summarizeEnrolments(checked);
  if (!(await deps.repo.setJobChecked(ctx.tenantId, job.id, summary))) return { ok: false, status: 409, reason: "notEditable" };
  await deps.audit({
    action: "import.checked",
    jobId: job.id,
    branchId: job.branchId,
    metadata: {
      ready: summary.ready,
      warning: summary.warning,
      error: summary.error,
      duplicate: summary.duplicate,
      crossBranchMatches: 0,
      // Students are looked up in the job's own branch only: no cross-branch read.
      lookups: 0,
    },
  });
  return { ok: true, summary, notSaved: [] };
}

/** What a row's problems and match mean for the commit. */
function signature(r: { problems: CheckedEnrolmentRow["problems"]; data: CheckedEnrolmentRow["data"] }): string {
  const problems = r.problems
    .map((p) => [p.code, p.level, p.field ?? "", p.otherRow ?? "", p.studentCode ?? "", p.value ?? ""].join(":"))
    .sort()
    .join("|");
  const m = r.data.match;
  // Also what the commit derives (status from today's date, sessions and list price from the course).
  const derived = m ? [m.studentId, m.courseId, m.studentStatus, m.sessionsPurchased, m.listPriceVnd].join(":") : "";
  return `${problems}#${r.data.enrolmentStatus ?? ""}#${derived}`;
}

export type EnrolmentCommitResult =
  | { ok: true; counts: CommitCounts }
  | CheckFailure
  | { ok: false; status: 409; reason: "checkChanged" }
  | { ok: false; status: 422; reason: "blocking" | "nothingToImport" };

/**
 * Step 4 for an enrolment job, called by commitImport() once the job is locked and the
 * blocking rows checked. Throws CommitConflict (from the caller's module) through `conflict`
 * when a student changed under the commit.
 */
export async function commitEnrolmentImport(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob & { summary: JobSummary },
  conflict: () => Error,
): Promise<EnrolmentCommitResult> {
  const stored = await allRows(deps, ctx, job.id);
  if (stored.some((r) => r.action === null)) return { ok: false, status: 422, reason: "blocking" };
  const toImport = stored.filter((r) => r.action === "create");
  if (toImport.length === 0) return { ok: false, status: 422, reason: "nothingToImport" };
  for (const r of toImport) {
    if (!rowView(r, ctx.branchIds, job.kind).actions.includes("create")) return { ok: false, status: 409, reason: "checkChanged" };
  }

  await deps.repo.lockTenantImports(ctx.tenantId);
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const fresh = await checkAgainstRecords(deps, ctx, job, file.rows);
  const freshByRow = new Map(fresh.map((r) => [r.rowNumber, r]));
  if (freshByRow.size !== stored.length) return { ok: false, status: 409, reason: "checkChanged" };
  for (const r of stored) {
    const now = freshByRow.get(r.rowNumber);
    if (!now || signature(now) !== signature(r)) return { ok: false, status: 409, reason: "checkChanged" };
  }

  // From here on everything is written; any failure rolls the whole transaction back.
  if (!(await deps.repo.setJobCommitted(ctx.tenantId, job.id))) return { ok: false, status: 409, reason: "notEditable" };

  const plans = toImport.map((r) => ({ rowNumber: r.rowNumber, plan: freshByRow.get(r.rowNumber)!.plan! }));
  const created = await deps.repo.insertEnrolments(
    job,
    plans.map(
      ({ rowNumber, plan }): NewImportedEnrolment => ({
        rowNumber,
        studentId: plan.studentId,
        courseId: plan.courseId,
        startDate: plan.startDate,
        endDate: plan.endDate,
        sessionsPurchased: plan.sessionsPurchased,
        status: plan.status,
      }),
    ),
  );
  const enrolmentIdByRow = new Map(plans.map((p, i) => [p.rowNumber, created[i].id]));

  // Revision 1 of the agreed price, only where the file has one (AC4: unknown is no row, not 0).
  const priced = plans.filter((p) => p.plan.agreedPriceVnd !== null);
  await deps.repo.insertEnrolmentPrices(
    job,
    priced.map((p) => ({ enrolmentId: enrolmentIdByRow.get(p.rowNumber)!, agreedPriceVnd: p.plan.agreedPriceVnd!, listPriceVnd: p.plan.listPriceVnd })),
    ctx.userId,
  );

  // AC5: a current enrolment makes its student enrolled (once per student, audited).
  // #271: each of those students' leads moves to enrolled too (defaults row 147). Students are
  // handled in id order (lock order: a student, then its lead; as app_import_used_records locks).
  const previousByStudent = new Map<string, Awaited<ReturnType<typeof deps.repo.enrolStudent>>>();
  const leadByStudent = new Map<string, LeadUndoData>();
  const activePlans = plans.filter((p) => p.plan.status === "active").sort((a, b) => (a.plan.studentId < b.plan.studentId ? -1 : a.plan.studentId > b.plan.studentId ? 1 : 0));
  for (const { plan } of activePlans) {
    if (previousByStudent.has(plan.studentId)) continue;
    const previous = await deps.repo.enrolStudent(ctx.tenantId, plan.studentId);
    // Not visible any more (moved branch, deleted) since the check: refuse the whole commit.
    if (previous === null) throw conflict();
    previousByStudent.set(plan.studentId, previous);
    const moved = await deps.repo.markLeadEnrolled(plan.studentId, job.id);
    if (moved.moved) leadByStudent.set(plan.studentId, { eventId: moved.eventId, fromStage: moved.fromStage, lostReason: moved.lostReason });
    if (previous.status !== "enrolled") {
      await deps.audit({
        action: "import.student_enrolled",
        jobId: job.id,
        studentId: plan.studentId,
        branchId: job.branchId,
        metadata: { importJobId: job.id, previousStatus: previous.status },
      });
    }
  }
  const enrolled = new Set<string>();
  const leadStored = new Set<string>();
  const outcomes: RowOutcome[] = plans.map(({ rowNumber, plan }) => {
    const previous = previousByStudent.get(plan.studentId);
    // The first row that changed the student keeps the previous status for undo (#31).
    const changedHere = previous && previous.status !== "enrolled" && !enrolled.has(plan.studentId);
    if (changedHere) enrolled.add(plan.studentId);
    // The first row of the student also keeps the lead's previous stage for undo (#271).
    const leadUndo = leadByStudent.get(plan.studentId);
    const leadHere = leadUndo && !leadStored.has(plan.studentId);
    if (leadHere) leadStored.add(plan.studentId);
    return {
      rowNumber,
      status: "imported",
      studentId: plan.studentId,
      guardianId: null,
      enrolmentId: enrolmentIdByRow.get(rowNumber)!,
      undoData: { createdEnrolment: true, ...(changedHere ? { previousStudentStatus: previous } : {}), ...(leadHere ? { lead: leadUndo } : {}) },
    };
  });
  for (const r of stored) {
    if (r.action === "skip") outcomes.push({ rowNumber: r.rowNumber, status: "skipped", studentId: null, guardianId: null, undoData: null });
  }
  await deps.repo.writeRowOutcomes(ctx.tenantId, job.id, outcomes);

  const counts: CommitCounts = {
    created: plans.length,
    filled: 0,
    skipped: stored.length - toImport.length,
    familiesCreated: 0,
    familiesReused: 0,
    enrolmentsCreated: plans.length,
    enrolledCount: enrolled.size,
    leadsEnrolled: leadByStudent.size,
    pricesUnknown: plans.length - priced.length,
  };
  await deps.repo.setCommitSummary(ctx.tenantId, job.id, { ...job.summary, committed: counts });
  // Audit keys may not name a person ("leads…"), so the count is `enquiriesEnrolled` there.
  const { leadsEnrolled, ...auditCounts } = counts;
  await deps.audit({
    action: "import.committed",
    jobId: job.id,
    branchId: job.branchId,
    metadata: { ...auditCounts, enrolmentsCreated: counts.enrolmentsCreated!, enquiriesEnrolled: leadsEnrolled, lookups: 0, kind: "enrolments" },
  });
  return { ok: true, counts };
}
