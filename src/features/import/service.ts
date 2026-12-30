import type { ImportKind, SyllabusImportMode } from "@/db/schema";
import type { ImportFillableField } from "@/lib/audit/actions";
import type { FileStorage } from "@/lib/storage";
import type { PermissionContext } from "@/lib/permissions/map";
import {
  checkRows,
  checkValues,
  summarize,
  type CheckedRow,
  type CheckSummary,
  type ClassPlan,
  type ExistingMatch,
  type Problem,
  type RowAction,
  type RowResult,
  type TeacherCandidate,
} from "./check";
import { summarizeEnrolments } from "./enrolment-check";
import { NOT_SAVED_FIELDS, type ImportFieldKey } from "./fields";
import { checkMapping, customKeyOf, headerSignature, isCustomTarget, suggestMapping, type ColumnMapping, type MappingProblem } from "./mapping";
import type { StudentFormField } from "@/features/student-fields/types";
import { parseAllRows, parsePreview, ParseError, type ParseErrorCode, type Preview } from "./parse";
import { runEnrolmentCheck } from "./enrolment-import";
import { runPaymentCheck } from "./payment-import";
import { chooseClassRow, runClassCheck } from "./class-import";
import { classRowActions, summarizeClasses } from "./class-check";
import { runPlaceCheck } from "./place-import";
import { summarizePlaces } from "./place-check";
import { summarizePayments } from "./payment-check";
import { authorizeImportAnywhere, authorizeImportKind } from "./rights";
import { authorizeSyllabusCourse, runSyllabusCheck, syllabusSummary } from "./syllabus-import";
import type { ImportJob, ImportRepository, StoredRow } from "./repository";

/** An audit entry for the request's transaction (entry points pass writeAudit, tests a spy). */
export type ImportAuditEntry =
  | { action: "import.uploaded"; jobId: string; branchId: string; metadata: { totalRows: number } }
  | {
      action: "import.checked";
      jobId: string;
      branchId: string;
      metadata: {
        ready: number;
        warning: number;
        error: number;
        duplicate: number;
        crossBranchMatches: number;
        /** Distinct parent phones looked up across branches (the cross-branch read's size). */
        lookups: number;
      };
    }
  | { action: "import.error_file_downloaded"; jobId: string; branchId: string; metadata: { rows: number } }
  | {
      action: "import.committed";
      jobId: string;
      branchId: string;
      metadata: {
        created: number;
        filled: number;
        skipped: number;
        familiesCreated: number;
        familiesReused: number;
        lookups: number;
        kind?: ImportKind;
        enrolmentsCreated?: number;
        enrolledCount?: number;
        enquiriesEnrolled?: number;
        pricesUnknown?: number;
        lessonsCreated?: number;
        lessonsRemoved?: number;
        syllabusMode?: SyllabusImportMode;
        courseId?: string;
        upcomingUpdatedCount?: number;
        /** Payment imports (#87): a count, never an amount. */
        paymentsCreated?: number;
        /** Teacher and room imports (#177): counts. */
        profilesCreated?: number;
        matchedCount?: number;
        roomsCreated?: number;
        /** Class imports (#177): counts. */
        classesCreated?: number;
        lessonsPlanned?: number;
        placedCount?: number;
      };
    }
  | {
      action: "import.undone";
      jobId: string;
      branchId: string;
      metadata: {
        kind: ImportKind;
        recordsRemoved: number;
        familiesRemoved: number;
        enrolmentsRemoved: number;
        fieldsCleared: number;
        statusesRestored: number;
        enquiriesRestored?: number;
        enquiriesKept?: number;
        rows: number;
        lessonsRemoved?: number;
        lessonsRestored?: number;
        courseId?: string;
        upcomingUpdatedCount?: number;
        paymentsRemoved?: number;
        profilesCreated?: number;
        matchedCount?: number;
        roomsCreated?: number;
        classesCreated?: number;
        lessonsPlanned?: number;
        placedCount?: number;
      };
    }
  | {
      /** Entity: the existing teacher a teachers import linked to the job's branch (#177). */
      action: "import.teacher_linked";
      jobId: string;
      teacherId: string;
      branchId: string;
      metadata: { importJobId: string; branchAdded: boolean; loginBranchAdded: boolean; fields: ("phone" | "email")[] };
    }
  | {
      /** Entity: the existing student set to enrolled by an enrolment import (#30). */
      action: "import.student_enrolled";
      jobId: string;
      studentId: string;
      branchId: string;
      metadata: { importJobId: string; previousStatus: "lead" | "left" };
    }
  | {
      /** Entity: the existing student (not the job). */
      action: "import.student_filled";
      jobId: string;
      studentId: string;
      branchId: string;
      metadata: { importJobId: string; fields: (ImportFillableField | "customFields")[] };
    };

export type ImportDeps = {
  /** FEATURE_STUDENT_FIELDS (#172): students files offer and check the center's own fields. Off or missing: they do not. */
  studentFields?: boolean;
  storage: FileStorage;
  repo: ImportRepository;
  newId: () => string;
  now: () => Date;
  audit: (entry: ImportAuditEntry) => Promise<void>;
};

// Permission checks (issue #6): authorize() throws ForbiddenError when the role may not import
// or the branch is not one of the user's; the Route Handler answers 403 and audits it.

/**
 * The center's own student fields a students file can map columns to (#172, `custom:<key>`); [] for other kinds and
 * while FEATURE_STUDENT_FIELDS is off. The row's role is already checked by the caller (import write).
 */
export async function importCustomFields(deps: ImportDeps, kind: ImportKind): Promise<StudentFormField[]> {
  return deps.studentFields === true && kind === "students" ? deps.repo.studentFormFields() : [];
}

export type UploadResult =
  | {
      ok: true;
      jobId: string;
      kind: ImportKind;
      preview: Preview;
      mapping: ColumnMapping;
      mappingSource: "saved" | "suggested";
      /** The fields a column can also be mapped to as `custom:<key>`, after the built-in ones. */
      customFields: StudentFormField[];
    }
  | { ok: false; status: 400; error: ParseErrorCode }
  /** Syllabus imports (#91): the course is missing or not visible. */
  | { ok: false; status: 404 };

/** Step 1: store the file privately, read the preview, and suggest a mapping. */
export async function uploadImportFile(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { branchId: string; kind?: ImportKind; courseId?: string; fileName: string; contentType: string; bytes: Uint8Array },
): Promise<UploadResult> {
  const kind = input.kind ?? "students";
  // Payments (#87): tuition write at the branch plus payments.record_roles; other kinds: import.write.
  await authorizeImportKind(deps.repo, ctx, "write", kind, input.branchId, { type: "import_job" });
  // Syllabus imports (#91 AC5): only who may edit the course's syllabus (403), for a course that exists (404).
  if (kind === "syllabus" && (!input.courseId || !(await authorizeSyllabusCourse(deps, ctx, input.courseId)))) {
    return { ok: false, status: 404 };
  }

  let preview: Preview;
  try {
    preview = parsePreview(input.fileName, input.bytes);
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, status: 400, error: e.code };
    throw e;
  }

  const jobId = deps.newId();
  // The key holds ids only, never the original file name (which may contain personal data).
  const fileKey = `tenants/${ctx.tenantId}/branches/${input.branchId}/imports/${jobId}`;
  await deps.repo.createJob({
    id: jobId,
    tenantId: ctx.tenantId,
    branchId: input.branchId,
    createdBy: ctx.userId,
    kind,
    courseId: kind === "syllabus" ? input.courseId! : null,
    fileKey,
    fileName: input.fileName,
    headers: preview.headers,
    totalRows: preview.totalRows,
    createdAt: deps.now(),
  });

  const saved = await deps.repo.findMapping(ctx.tenantId, input.branchId, kind, headerSignature(preview.headers));
  // The file is written last, so a failed database write leaves no file without a job.
  await deps.storage.put(fileKey, input.bytes, {
    tenantId: ctx.tenantId,
    branchId: input.branchId,
    contentType: input.contentType,
    byteLength: input.bytes.byteLength,
  });
  await deps.audit({ action: "import.uploaded", jobId, branchId: input.branchId, metadata: { totalRows: preview.totalRows } });
  const customFields = await importCustomFields(deps, kind);
  // A saved mapping may name a field removed since: that column is ignored.
  const inUse = new Set(customFields.map((f) => f.key));
  const savedMapping = saved?.mapping.map((m) => (isCustomTarget(m) && !inUse.has(customKeyOf(m)) ? null : m));
  return savedMapping
    ? { ok: true, jobId, kind, preview, mapping: savedMapping, mappingSource: "saved", customFields }
    : { ok: true, jobId, kind, preview, mapping: suggestMapping(preview.headers, kind, customFields), mappingSource: "suggested", customFields };
}

export type SaveMappingResult =
  | { ok: true }
  | { ok: false; status: 404 | 409 }
  | { ok: false; status: 422; problem: MappingProblem };

/**
 * Step 2: save the mapping on the job, and for the job's tenant and branch so that it is
 * suggested for later files with the same headers.
 */
export async function saveImportMapping(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string; mapping: readonly unknown[] },
): Promise<SaveMappingResult> {
  // Roles that never import get 403 before the lookup (row-level security would hide the job,
  // which would answer 404). Without a branch, this checks the role and any branch.
  authorizeImportAnywhere(ctx, "write", { type: "import_job", id: input.jobId });
  const job = await deps.repo.getJob(ctx.tenantId, input.jobId);
  if (!job) return { ok: false, status: 404 };
  // The branch comes from the stored job, never from the client (0007 step 3).
  await authorizeImportKind(deps.repo, ctx, "write", job.kind, job.branchId, { type: "import_job", id: job.id });
  // Syllabus imports (#91 AC5): mapping the job needs the right to edit the course's syllabus.
  if (job.kind === "syllabus" && !(await authorizeSyllabusCourse(deps, ctx, job.courseId!))) return { ok: false, status: 404 };
  if (job.status !== "mapping" && job.status !== "validated") return { ok: false, status: 409 };

  const customKeys = new Set((await importCustomFields(deps, job.kind)).map((f) => f.key));
  const problem = checkMapping(job.headers, input.mapping, job.kind, customKeys);
  if (problem) return { ok: false, status: 422, problem };

  // The job keeps the mapping it will be checked with (#27); a later file with the same
  // headers in this branch gets it suggested. A job past the check step cannot be remapped.
  if (!(await deps.repo.setJobMapping(ctx.tenantId, job.id, input.mapping as ColumnMapping))) {
    return { ok: false, status: 409 };
  }
  await deps.repo.saveMapping({
    tenantId: ctx.tenantId,
    branchId: job.branchId,
    kind: job.kind,
    headerSignature: headerSignature(job.headers),
    headers: job.headers,
    mapping: input.mapping as ColumnMapping,
    updatedBy: ctx.userId,
    updatedAt: deps.now(),
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Step 3: check (#27)

export type CheckFailure =
  | { ok: false; status: 404 }
  | { ok: false; status: 409; reason: "notEditable" | "noMapping" | "fileMissing" | "fileChanged" | "checkFirst" };

/**
 * Loads the job for a step after mapping, applying the role, branch and status rules.
 * Steps that change the job need `import.write`, reading steps `import.read`; a denial throws
 * ForbiddenError (403, audited by the entry point). A job hidden by RLS answers 404.
 */
export async function jobForCheck(
  deps: ImportDeps,
  ctx: PermissionContext,
  jobId: string,
  opts: { editable: boolean },
): Promise<{ ok: true; job: ImportJob } | CheckFailure> {
  const action = opts.editable ? "write" : "read";
  // Roles that never import get 403 before the lookup (RLS would hide the job: 404).
  authorizeImportAnywhere(ctx, action, { type: "import_job", id: jobId });
  const job = await deps.repo.getJob(ctx.tenantId, jobId);
  if (!job) return { ok: false, status: 404 };
  // The branch comes from the stored job, never from the client (0007 step 3). A payments job
  // needs the tuition rights of its branch (AC6), also to read its preview and error file.
  await authorizeImportKind(deps.repo, ctx, action, job.kind, job.branchId, { type: "import_job", id: job.id });
  if (opts.editable && job.status !== "mapping" && job.status !== "validated") {
    return { ok: false, status: 409, reason: "notEditable" };
  }
  // Syllabus imports (#91 AC5): changing the job needs the right to edit the course's syllabus.
  if (opts.editable && job.kind === "syllabus" && !(await authorizeSyllabusCourse(deps, ctx, job.courseId!))) return { ok: false, status: 404 };
  return { ok: true, job };
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function dateIn(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export const chunks = <T>(xs: T[], size: number) => Array.from({ length: Math.ceil(xs.length / size) }, (_, i) => xs.slice(i * size, (i + 1) * size));

export async function readJobFile(deps: ImportDeps, job: ImportJob) {
  const stored = await deps.storage.get(job.tenantId, job.fileKey);
  if (!stored) return { ok: false as const, reason: "fileMissing" as const };
  const parsed = parseAllRows(job.fileName, stored.bytes);
  if (parsed.headers.join("\n") !== job.headers.join("\n")) return { ok: false as const, reason: "fileChanged" as const };
  return { ok: true as const, ...parsed };
}

function existingGuardianPhones(existing: readonly ExistingMatch[]): Set<string> {
  return new Set(existing.map((m) => m.guardianPhone));
}

export type CheckResult = { ok: true; summary: CheckSummary; notSaved: ImportFieldKey[] } | CheckFailure;

/** Mapped fields the commit will not save on the student record (shown before the commit). */
export function notSavedFields(mapping: ColumnMapping | null, kind: ImportKind = "students"): ImportFieldKey[] {
  if (kind !== "students") return [];
  return NOT_SAVED_FIELDS.filter((f) => mapping?.includes(f));
}

/**
 * Checks every row of a mapped job: values, codes, duplicates and siblings (issue #27). Stores
 * one import_row per data row and the summary on the job; nothing else is written. Running it
 * again replaces the previous result (and the actions chosen).
 */
export async function runImportCheck(deps: ImportDeps, ctx: PermissionContext, input: { jobId: string }): Promise<CheckResult> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: true });
  if (!found.ok) return found;
  const { job } = found;
  if (!job.mapping) return { ok: false, status: 409, reason: "noMapping" };

  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  if (job.kind === "enrolments") return runEnrolmentCheck(deps, ctx, job, file.rows);
  if (job.kind === "syllabus") return runSyllabusCheck(deps, ctx, job, file.rows);
  if (job.kind === "payments") return runPaymentCheck(deps, ctx, job, file.rows);
  if (job.kind === "teachers" || job.kind === "rooms") return runPlaceCheck(deps, ctx, job, file.rows);
  if (job.kind === "classes") return runClassCheck(deps, ctx, job, file.rows);

  // Values first, to know which phones and codes to look up.
  const today = dateIn(await deps.repo.tenantTimeZone(ctx.tenantId), deps.now());
  const customFields = await importCustomFields(deps, job.kind);
  const values = file.rows.map((r) => checkValues(r, job.mapping!, today, customFields).data);
  const phones = [...new Set(values.flatMap((d) => (d.parentPhone ? [d.parentPhone] : [])))];
  const codes = [...new Set(values.flatMap((d) => (d.studentCode ? [d.studentCode] : [])))];
  const existing: ExistingMatch[] = [];
  for (const batch of chunks(phones, 1000)) existing.push(...(await deps.repo.matchStudents(batch)));
  const taken = new Set<string>();
  for (const batch of chunks(codes, 1000)) for (const c of await deps.repo.codesTaken(batch)) taken.add(c);

  const checked = checkRows(file.rows, job.mapping, { today, userBranchIds: ctx.branchIds, existing, takenCodes: taken, customFields });
  await deps.repo.replaceRows(job, checked.map(toStoredRow));
  const summary = summarize(checked, { userBranchIds: ctx.branchIds, existingGuardianPhones: existingGuardianPhones(existing) });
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
      crossBranchMatches: summary.crossBranchMatches,
      lookups: phones.length,
    },
  });
  return { ok: true, summary, notSaved: notSavedFields(job.mapping) };
}

export function toStoredRow(r: CheckedRow): StoredRow {
  return {
    rowNumber: r.rowNumber,
    data: r.data,
    status: r.result === "error" ? "error" : "valid",
    problems: r.problems,
    action: r.action,
    fillStudentId: r.fillStudentId,
    teacherId: r.teacherId ?? null,
  };
}

/**
 * A checked row for the screen, for the user asking now (who may not be the one who ran the
 * check): student ids only for students in their branches, and "fill" only for those.
 */
export type RowView = {
  rowNumber: number;
  result: RowResult;
  studentFullName: string | null;
  parentPhone: string | null;
  /** Enrolment imports: the matched student's code and the course name as written. */
  studentCode?: string | null;
  courseName?: string | null;
  /** Syllabus imports (#91): the lesson number (if the file has one) and title. */
  lessonNumber?: string | null;
  lessonTitle?: string | null;
  /** Payment imports (#87): the day and amount (VND) of the payment; only for tuition roles (the job is theirs). */
  paidOn?: string | null;
  amountVnd?: number | null;
  /** Teacher imports (#177): the name as written, and the teachers the row may mean (never their phone or email). */
  teacherFullName?: string | null;
  candidates?: TeacherCandidate[];
  /** Room imports (#177). */
  roomName?: string | null;
  roomCapacity?: number | null;
  /** The teacher a "link" row names. */
  teacherId?: string | null;
  /** Class imports (#177): the class's code, name and schedule text as written, the teacher as written, and the plan the save follows. */
  classCode?: string | null;
  className?: string | null;
  scheduleText?: string | null;
  startDate?: string | null;
  classPlan?: ClassPlan | null;
  /** The student a row places in its class. */
  roster?: { studentCode: string; studentFullName: string; classCode: string } | null;
  /** Staff's fixes kept on the row (first row of a class). */
  corrections?: Record<string, unknown> | null;
  problems: Problem[];
  actions: RowAction[];
  action: RowAction | null;
};

export function rowView(r: StoredRow, viewerBranchIds: readonly string[], kind: ImportKind = "students"): RowView {
  const result: RowResult =
    r.status === "error" ? "error" : r.problems.some((p) => p.level === "warning") ? "warning" : "ready";
  if (kind === "syllabus") {
    return {
      rowNumber: r.rowNumber,
      result,
      studentFullName: null,
      parentPhone: null,
      lessonNumber: r.data.lessonNumber ?? null,
      lessonTitle: r.data.lessonTitle ?? null,
      problems: r.problems,
      actions: result === "error" ? ["skip"] : ["create", "skip"],
      action: r.action,
    };
  }
  if (kind === "classes") {
    return {
      rowNumber: r.rowNumber,
      result,
      studentFullName: r.data.roster?.studentFullName ?? r.data.studentFullName ?? null,
      parentPhone: r.data.parentPhone ?? null,
      studentCode: r.data.roster?.studentCode ?? r.data.studentCode ?? null,
      courseName: r.data.courseName ?? null,
      teacherFullName: r.data.teacherFullName ?? null,
      candidates: r.data.teacherCandidates ?? [],
      roomName: r.data.roomName ?? null,
      classCode: r.data.classCode ?? null,
      className: r.data.className ?? null,
      scheduleText: r.data.scheduleText ?? null,
      startDate: r.data.startDate ?? null,
      classPlan: r.data.classPlan ?? null,
      roster: r.data.roster ? { studentCode: r.data.roster.studentCode, studentFullName: r.data.roster.studentFullName, classCode: r.data.roster.classCode } : null,
      corrections: r.corrections ?? null,
      problems: r.problems,
      actions: classRowActions(result, r.data, r.problems),
      action: r.action,
    };
  }
  if (kind === "rooms" || kind === "teachers") {
    const codes = new Set(r.problems.map((p) => p.code));
    const candidates = r.data.teacherCandidates ?? [];
    const actions: RowAction[] =
      result === "error" || codes.has("roomExists")
        ? ["skip"]
        : codes.has("likelyDuplicateRow")
          ? ["skip", "create"]
          : kind === "teachers" && candidates.some((c) => c.isActive)
            ? ["link", "create", "skip"]
            : ["create", "skip"];
    return {
      rowNumber: r.rowNumber,
      result,
      studentFullName: null,
      parentPhone: null,
      ...(kind === "teachers"
        ? { teacherFullName: r.data.teacherFullName ?? null, candidates, teacherId: r.teacherId ?? null }
        : { roomName: r.data.roomName ?? null, roomCapacity: r.data.roomCapacity ? Number(r.data.roomCapacity) : null }),
      problems: r.problems,
      actions,
      action: r.action,
    };
  }
  if (kind === "payments") {
    const codes = new Set(r.problems.map((p) => p.code));
    const duplicate = codes.has("existingPayment") || codes.has("likelyDuplicatePayment");
    return {
      rowNumber: r.rowNumber,
      result,
      studentFullName: r.data.payment?.studentFullName ?? r.data.studentFullName ?? null,
      parentPhone: r.data.parentPhone ?? null,
      studentCode: r.data.payment?.studentCode ?? r.data.studentCode ?? null,
      courseName: r.data.courseName ?? null,
      paidOn: r.data.paidOn ?? null,
      amountVnd: r.data.payment?.amountVnd ?? (r.data.amountVnd ? Number(r.data.amountVnd) : null),
      problems: r.problems,
      actions: result === "error" ? ["skip"] : duplicate ? ["skip", "create"] : ["create", "skip"],
      action: r.action,
    };
  }
  if (kind === "enrolments") {
    // Never the agreed price: only the fields staff need to find the row in their file.
    const codes = new Set(r.problems.map((p) => p.code));
    const duplicate = codes.has("existingEnrolment") || codes.has("likelyDuplicateRow");
    return {
      rowNumber: r.rowNumber,
      result,
      studentFullName: r.data.match?.studentFullName ?? r.data.studentFullName ?? null,
      parentPhone: r.data.parentPhone ?? null,
      studentCode: r.data.match?.studentCode ?? r.data.studentCode ?? null,
      courseName: r.data.courseName ?? null,
      problems: r.problems,
      actions: result === "error" ? ["skip"] : duplicate ? ["skip", "create"] : ["create", "skip"],
      action: r.action,
    };
  }
  const own = new Set(viewerBranchIds);
  const problems = r.problems.map((p) =>
    p.studentId !== undefined && !(p.branchId && own.has(p.branchId)) ? { ...p, studentId: undefined } : p,
  );
  return {
    rowNumber: r.rowNumber,
    result,
    studentFullName: r.data.studentFullName ?? null,
    parentPhone: r.data.parentPhone ?? null,
    problems,
    actions: allowedActions(r, result, own),
    action: r.action,
  };
}

/** The branch of the student a "fill" would update, from the stored match. */
function fillBranch(r: StoredRow): string | null {
  if (!r.fillStudentId) return null;
  return r.problems.find((p) => p.studentId === r.fillStudentId)?.branchId ?? null;
}

function allowedActions(r: StoredRow, result: RowResult, own: ReadonlySet<string>): RowAction[] {
  const codes = new Set(r.problems.map((p) => p.code));
  if (result === "error") return ["skip"];
  const branch = fillBranch(r);
  const fill: RowAction[] = branch && own.has(branch) ? ["fill"] : [];
  if (codes.has("likelyDuplicateStudent")) return ["skip", ...fill];
  if (codes.has("likelyDuplicateRow")) return ["skip", "create"];
  if (codes.has("possibleDuplicateStudent")) return ["create", "skip", ...fill];
  return ["create", "skip"];
}

export const ROW_PAGE_MAX = 200;

export type RowsResult = { ok: true; items: RowView[]; nextAfterRow: number | null } | CheckFailure;

/** Checked rows, by row number (keyset: rows after `afterRow`). */
export async function listImportRows(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string; afterRow: number; limit: number; problemsOnly: boolean },
): Promise<RowsResult> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: false });
  if (!found.ok) return found;
  if (found.job.status === "mapping") return { ok: false, status: 409, reason: "checkFirst" };
  const limit = Math.min(Math.max(input.limit, 1), ROW_PAGE_MAX);
  const rows = await deps.repo.listRows(ctx.tenantId, input.jobId, { ...input, limit: limit + 1 });
  const items = rows.slice(0, limit).map((r) => rowView(r, ctx.branchIds, found.job.kind));
  return { ok: true, items, nextAfterRow: rows.length > limit ? items[items.length - 1].rowNumber : null };
}

export type RowActionResult =
  | { ok: true; summary: CheckSummary }
  | CheckFailure
  | { ok: false; status: 422; reason: "actionNotAllowed" | "teacherNotCandidate" | "corrections" };

/** Chooses what happens to one row at commit (skip, create, or fill an existing student's empty fields). */
export async function chooseRowAction(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string; rowNumber: number; action: RowAction; teacherId?: string; corrections?: Record<string, unknown> },
): Promise<RowActionResult> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: true });
  if (!found.ok) return found;
  if (found.job.status !== "validated") return { ok: false, status: 409, reason: "checkFirst" };
  const row = await deps.repo.getRow(ctx.tenantId, input.jobId, input.rowNumber);
  if (!row) return { ok: false, status: 404 };
  if (found.job.kind === "classes") {
    // Staff's fixes may change what the row can do, so the class check decides the action (class-import.ts).
    const done = await chooseClassRow(deps, ctx, found.job, row, input);
    if (!done.ok) return done;
  } else if (!rowView(row, ctx.branchIds, found.job.kind).actions.includes(input.action)) return { ok: false, status: 422, reason: "actionNotAllowed" };
  else if (found.job.kind === "teachers") {
    // The teacher must be one of the candidates the server computed for the row (never a client-chosen id), and active.
    if (input.action === "link") {
      const chosen = row.data.teacherCandidates?.find((c) => c.teacherId === input.teacherId);
      if (!chosen || !chosen.isActive) return { ok: false, status: 422, reason: "teacherNotCandidate" };
    } else if (input.teacherId !== undefined && !row.data.teacherCandidates?.some((c) => c.teacherId === input.teacherId)) {
      return { ok: false, status: 422, reason: "teacherNotCandidate" };
    }
    await deps.repo.setRowChoice(ctx.tenantId, input.jobId, input.rowNumber, { action: input.action, teacherId: input.action === "link" ? input.teacherId! : null });
  } else {
    if (input.action === "link" || input.teacherId !== undefined) return { ok: false, status: 422, reason: "actionNotAllowed" };
    if (input.corrections !== undefined) return { ok: false, status: 422, reason: "corrections" };
    await deps.repo.setRowAction(ctx.tenantId, input.jobId, input.rowNumber, input.action);
  }
  const summary = await recomputeSummary(deps, ctx, found.job);
  if (!summary) return { ok: false, status: 409, reason: "notEditable" };
  return { ok: true, summary };
}

export async function allRows(deps: ImportDeps, ctx: PermissionContext, jobId: string): Promise<StoredRow[]> {
  const out: StoredRow[] = [];
  for (let after = 0; ; ) {
    const page = await deps.repo.listRows(ctx.tenantId, jobId, { afterRow: after, limit: 2000, problemsOnly: false });
    out.push(...page);
    if (page.length < 2000) return out;
    after = page[page.length - 1].rowNumber;
  }
}

/** Recounts after a choice and stores the summary; null when the job left the check step. */
async function recomputeSummary(deps: ImportDeps, ctx: PermissionContext, job: ImportJob): Promise<CheckSummary | null> {
  const rows = await allRows(deps, ctx, job.id);
  if (job.kind === "syllabus") {
    const summary = await syllabusSummary(
      deps,
      ctx,
      job,
      rows.map((r) => ({ result: rowView(r, ctx.branchIds, job.kind).result, problems: r.problems, action: r.action })),
    );
    return (await deps.repo.setJobChecked(ctx.tenantId, job.id, summary)) ? summary : null;
  }
  if (job.kind === "classes") {
    const summary = summarizeClasses(rows.map((r) => ({ data: r.data, result: rowView(r, ctx.branchIds, job.kind).result, problems: r.problems, action: r.action })));
    return (await deps.repo.setJobChecked(ctx.tenantId, job.id, summary)) ? summary : null;
  }
  if (job.kind === "rooms" || job.kind === "teachers") {
    const summary = summarizePlaces(rows.map((r) => ({ result: rowView(r, ctx.branchIds, job.kind).result, problems: r.problems, action: r.action })));
    return (await deps.repo.setJobChecked(ctx.tenantId, job.id, summary)) ? summary : null;
  }
  if (job.kind === "payments") {
    const summary = summarizePayments(
      rows.map((r) => ({ data: r.data, result: rowView(r, ctx.branchIds, job.kind).result, problems: r.problems, action: r.action })),
    );
    return (await deps.repo.setJobChecked(ctx.tenantId, job.id, summary)) ? summary : null;
  }
  if (job.kind === "enrolments") {
    const summary = summarizeEnrolments(
      rows.map((r) => ({ data: r.data, result: rowView(r, ctx.branchIds, job.kind).result, problems: r.problems, action: r.action })),
    );
    return (await deps.repo.setJobChecked(ctx.tenantId, job.id, summary)) ? summary : null;
  }
  const phones = new Set<string>();
  for (const r of rows) {
    if (r.data.parentPhone && r.problems.some((p) => p.code === "existingGuardian" || p.code.endsWith("DuplicateStudent"))) {
      phones.add(r.data.parentPhone);
    }
  }
  const summary = summarize(
    rows.map((r) => ({ data: r.data, result: rowView(r, ctx.branchIds).result, problems: r.problems, action: r.action })),
    { userBranchIds: ctx.branchIds, existingGuardianPhones: phones },
  );
  return (await deps.repo.setJobChecked(ctx.tenantId, job.id, summary)) ? summary : null;
}

/** The job's current summary (for the screen after a reload). */
export async function getImportSummary(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string },
): Promise<{ ok: true; summary: CheckSummary; notSaved: ImportFieldKey[] } | CheckFailure> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: false });
  if (!found.ok) return found;
  // Read only (GET): the stored summary of the last check or choice.
  if (found.job.status !== "validated" || !found.job.summary) return { ok: false, status: 409, reason: "checkFirst" };
  return { ok: true, summary: found.job.summary, notSaved: notSavedFields(found.job.mapping, found.job.kind) };
}

export type ErrorFileResult = { ok: true; kind: ImportKind; headers: string[]; rows: { cells: string[]; problems: Problem[] }[] } | CheckFailure;

/**
 * Rows for the error file (AC8): the original columns of every error and warning row, with
 * its problems. The route renders the problems in Vietnamese and writes the .xlsx.
 */
export async function errorFileRows(deps: ImportDeps, ctx: PermissionContext, input: { jobId: string }): Promise<ErrorFileResult> {
  const found = await jobForCheck(deps, ctx, input.jobId, { editable: false });
  if (!found.ok) return found;
  const { job } = found;
  if (job.status === "mapping") return { ok: false, status: 409, reason: "checkFirst" };
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const stored = new Map((await allRows(deps, ctx, job.id)).map((r) => [r.rowNumber, r]));
  const rows = file.rows.flatMap((r) => {
    const s = stored.get(r.rowNumber);
    const problems = s?.problems.filter((p) => p.level !== "info") ?? [];
    return problems.length ? [{ cells: [String(r.rowNumber), ...r.cells], problems }] : [];
  });
  await deps.audit({ action: "import.error_file_downloaded", jobId: job.id, branchId: job.branchId, metadata: { rows: rows.length } });
  return { ok: true, kind: job.kind, headers: job.headers, rows };
}
