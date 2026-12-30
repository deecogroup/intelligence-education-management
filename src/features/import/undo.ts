// Import undo (issue #31, defaults row 18): removes everything one committed job created, all or
// nothing, in the request's one transaction. Order (docs/specs/architecture.md, "Migrated:
// import undo"): lock the job, ask the database which records were used since the commit
// (app_import_used_records, which also locks them), refuse with that list if any, set the job
// undone (the database stamps who and when; the undo exceptions need this write), then remove
// and restore, mark the rows undone, store the counts and audit.
//
// Row-level security skips a refused DELETE or UPDATE without an error, so every step compares
// what it removed with what the job wrote and throws UndoConflict on a mismatch: the whole undo
// rolls back instead of leaving half a job behind.
import type { ImportKind } from "@/db/schema";
import { IMPORT_FILLABLE_FIELDS } from "@/lib/audit/actions";
import { isCustomTarget } from "./mapping";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { authorizeImportAnywhere, authorizeImportKind, seesAllImportKinds } from "./rights";
import type { FilledField, ImportHistoryItem, LeadUndoData, PreviousStudentStatus, UndoCounts, UsedRecord } from "./repository";
import type { ImportDeps } from "./service";
import { authorizeSyllabusCourse } from "./syllabus-import";

/** Thrown inside the undo to roll it back when the records changed under it. */
export class UndoConflict extends Error {
  constructor() {
    super("import undo conflict");
    this.name = "UndoConflict";
  }
}

export type UndoFailure =
  | { ok: false; status: 404 }
  | { ok: false; status: 409; reason: "notUndoable" }
  | { ok: false; status: 409; reason: "undoBlocked"; used: UsedRecord[] };

export type UndoResult = { ok: true; counts: UndoCounts } | UndoFailure;

async function undoableJob(deps: ImportDeps, ctx: PermissionContext, jobId: string) {
  // Roles that never import get 403 before the lookup (row-level security would answer 404).
  authorizeImportAnywhere(ctx, "write", { type: "import_job", id: jobId });
  const job = await deps.repo.lockJob(ctx.tenantId, jobId);
  if (!job) return null;
  // The branch comes from the stored job (0007 step 3). Row-level security already hides another
  // branch's job (404); this check is the backstop. A payments job (#87, defaults row 109): the
  // roles that record payments at its branch (tuition write + payments.record_roles).
  await authorizeImportKind(deps.repo, ctx, "write", job.kind, job.branchId, { type: "import_job", id: job.id });
  // Syllabus imports (#91 AC5): undoing needs the right to edit the course's syllabus.
  if (job.kind === "syllabus" && !(await authorizeSyllabusCourse(deps, ctx, job.courseId!))) return null;
  return job;
}

export type UndoPreview =
  | { ok: true; kind: ImportKind; status: "committed" | "undone"; used: UsedRecord[] }
  | { ok: false; status: 404 }
  | { ok: false; status: 409; reason: "notUndoable" };

/** Whether the job can be undone now, and if not which records block it (AC1, AC3). */
export async function previewUndo(deps: ImportDeps, ctx: PermissionContext, input: { jobId: string }): Promise<UndoPreview> {
  const job = await undoableJob(deps, ctx, input.jobId);
  if (!job) return { ok: false, status: 404 };
  if (job.status === "undone") return { ok: true, kind: job.kind, status: "undone", used: [] };
  if (job.status !== "committed") return { ok: false, status: 409, reason: "notUndoable" };
  return { ok: true, kind: job.kind, status: "committed", used: await deps.repo.usedRecords(ctx.tenantId, job.id) };
}

function previousStatus(undoData: Record<string, unknown> | null): PreviousStudentStatus | null {
  const p = undoData?.previousStudentStatus as PreviousStudentStatus | undefined;
  return p && (p.status === "lead" || p.status === "left") ? p : null;
}

function leadUndo(undoData: Record<string, unknown> | null): LeadUndoData | null {
  const l = undoData?.lead as Partial<LeadUndoData> | undefined;
  return l && typeof l.eventId === "string" && typeof l.fromStage === "string" ? { eventId: l.eventId, fromStage: l.fromStage, lostReason: l.lostReason ?? null } : null;
}

/** The columns and `custom:<key>` fields an import filled (undo_data.filled); anything else is ignored. */
function filledFields(undoData: Record<string, unknown> | null): FilledField[] {
  const filled = undoData?.filled;
  if (!Array.isArray(filled)) return [];
  return filled.filter((f): f is FilledField => isCustomTarget(f) || (IMPORT_FILLABLE_FIELDS as readonly string[]).includes(f as string));
}

/** Undoes a committed job (AC2, AC4, AC5). */
export async function undoImport(deps: ImportDeps, ctx: PermissionContext, input: { jobId: string }): Promise<UndoResult> {
  const job = await undoableJob(deps, ctx, input.jobId);
  if (!job) return { ok: false, status: 404 };
  if (job.status !== "committed") return { ok: false, status: 409, reason: "notUndoable" };

  // AC3: anything used since the commit blocks the whole undo; nothing is removed.
  const used = await deps.repo.usedRecords(ctx.tenantId, job.id);
  if (used.length > 0) return { ok: false, status: 409, reason: "undoBlocked", used };

  const rows = await deps.repo.undoRows(ctx.tenantId, job.id);
  if (!(await deps.repo.setJobUndone(ctx.tenantId, job.id))) return { ok: false, status: 409, reason: "notUndoable" };

  const counts: UndoCounts = { recordsRemoved: 0, familiesRemoved: 0, enrolmentsRemoved: 0, fieldsCleared: 0, statusesRestored: 0, rows: rows.length };
  if (job.kind === "payments") {
    // The one DELETE a payment allows (0048): the job's unvoided payments. Row-level security skips
    // a refused row without an error, so the count must match the rows the commit marked imported.
    counts.paymentsRemoved = await deps.repo.deleteJobPayments(ctx.tenantId, job.id);
    if (counts.paymentsRemoved !== rows.length) throw new UndoConflict();
  } else if (job.kind === "rooms") {
    counts.roomsRemoved = await deps.repo.undoRooms(job);
    if (counts.roomsRemoved !== rows.filter((r) => r.undoData?.createdRoom === true).length) throw new UndoConflict();
  } else if (job.kind === "teachers") {
    // The links first (the database function takes back exactly the branch and contact values they added), then
    // the teachers the job created. Every count is compared with the rows: a refused delete is skipped silently.
    const done = await deps.repo.undoTeachers(job);
    counts.matchesUndone = done.matchesUndone;
    counts.profilesRemoved = done.removed;
    if (done.removed !== rows.filter((r) => r.undoData?.createdTeacher === true).length) throw new UndoConflict();
    if (done.matchesUndone !== rows.filter((r) => r.undoData?.linked === true).length) throw new UndoConflict();
  } else if (job.kind === "classes") {
    // The places the rows made first, then the classes the job created (patterns and sessions go with them).
    // Every count is compared with the rows: a refused delete is skipped silently.
    const done = await deps.repo.undoClasses(job, rows.flatMap((r) => (r.classEnrolmentId ? [r.classEnrolmentId] : [])));
    if (done.placesRemoved !== rows.filter((r) => r.undoData?.placed === true).length) throw new UndoConflict();
    if (done.classesRemoved !== rows.filter((r) => r.undoData?.createdClass === true).length) throw new UndoConflict();
    counts.placesRemoved = done.placesRemoved;
    counts.classesRemoved = done.classesRemoved;
    counts.lessonsRemoved = done.lessonsRemoved;
  } else if (job.kind === "syllabus") {
    const expected = rows.filter((r) => r.undoData?.createdLesson === true).length;
    const done = await deps.repo.undoSyllabus(job);
    if (done.removed !== expected) throw new UndoConflict();
    counts.lessonsRemoved = done.removed;
    counts.lessonsRestored = done.restored;
    counts.upcomingUpdatedCount = done.relinked;
  } else if (job.kind === "enrolments") {
    const expected = rows.filter((r) => r.undoData?.createdEnrolment === true).length;
    counts.enrolmentsRemoved = await deps.repo.deleteJobEnrolments(ctx.tenantId, job.id);
    if (counts.enrolmentsRemoved !== expected) throw new UndoConflict();
    for (const r of rows) {
      const previous = previousStatus(r.undoData);
      if (!previous || !r.studentId) continue;
      if (!(await deps.repo.restoreStudentStatus(ctx.tenantId, r.studentId, previous))) throw new UndoConflict();
      counts.statusesRestored++;
    }
    // #271: leads the import moved go back, in student id order; one that changed since (or whose
    // student is still enrolled elsewhere) is left alone and never blocks the undo.
    const leadRows = rows
      .flatMap((r) => (r.studentId && leadUndo(r.undoData) ? [{ studentId: r.studentId, undo: leadUndo(r.undoData)! }] : []))
      .sort((a, b) => (a.studentId < b.studentId ? -1 : a.studentId > b.studentId ? 1 : 0));
    if (leadRows.length > 0) {
      counts.leadsRestored = 0;
      counts.leadsKept = 0;
      for (const l of leadRows) {
        const res = await deps.repo.undoLeadEnrolled(l.studentId, l.undo, job.id);
        if (res.restored) counts.leadsRestored++;
        else counts.leadsKept++;
      }
    }
  } else {
    const expected = rows.filter((r) => r.undoData?.createdStudent === true).length;
    counts.recordsRemoved = await deps.repo.deleteJobStudents(ctx.tenantId, job.id);
    if (counts.recordsRemoved !== expected) throw new UndoConflict();
    // Parents the job created; one a later import's student still links to is kept (AC5).
    counts.familiesRemoved = await deps.repo.deleteJobGuardians(ctx.tenantId, job.id);
    for (const r of rows) {
      const fields = filledFields(r.undoData);
      if (fields.length === 0 || !r.studentId) continue;
      if (!(await deps.repo.clearStudentFields(ctx.tenantId, r.studentId, fields))) throw new UndoConflict();
      counts.fieldsCleared += fields.length;
    }
  }

  if ((await deps.repo.markRowsUndone(ctx.tenantId, job.id)) !== rows.length) throw new UndoConflict();
  if (job.summary) await deps.repo.setUndoSummary(ctx.tenantId, job.id, { ...job.summary, undone: counts });
  const { leadsRestored, leadsKept, profilesRemoved, matchesUndone, roomsRemoved, classesRemoved, placesRemoved, ...auditCounts } = counts;
  const placeCounts = {
    ...(classesRemoved !== undefined ? { classesCreated: classesRemoved, placedCount: placesRemoved ?? 0 } : {}),
    ...(profilesRemoved !== undefined ? { profilesCreated: profilesRemoved, matchedCount: matchesUndone ?? 0 } : {}),
    ...(roomsRemoved !== undefined ? { roomsCreated: roomsRemoved } : {}),
  };
  const enquiries = leadsRestored === undefined ? {} : { enquiriesRestored: leadsRestored, enquiriesKept: leadsKept ?? 0 };
  await deps.audit({ action: "import.undone", jobId: job.id, branchId: job.branchId, metadata: { kind: job.kind, ...auditCounts, ...placeCounts, ...enquiries, ...(job.courseId ? { courseId: job.courseId } : {}) } });
  return { ok: true, counts };
}

export const HISTORY_LIMIT = 50;

/** The accountant sees payment imports, HR teacher imports (#177); the owner, managers and sales see every kind they may use. */
function historyKinds(ctx: PermissionContext): readonly ImportKind[] {
  return [...(can(ctx, "read", "tuition") ? (["payments"] as const) : []), ...(can(ctx, "read", "teachers") ? (["teachers"] as const) : [])];
}

/** Recent imports of the user's branches (AC1): newest first. */
export async function importHistory(deps: ImportDeps, ctx: PermissionContext): Promise<ImportHistoryItem[]> {
  authorizeImportAnywhere(ctx, "read", { type: "import_job" });
  // Row-level security lets the accountant read jobs of every kind: they see payment imports only.
  return deps.repo.listHistory(ctx.tenantId, { limit: HISTORY_LIMIT, ...(seesAllImportKinds(ctx) ? {} : { kinds: historyKinds(ctx) }) });
}

