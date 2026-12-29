// Class imports (issue #177, ADR 0022): the check, the row choices and the commit of a job of kind "classes".
// Rules for the rows are in class-check.ts (pure) and class-clash.ts (the #100 findings); undo is in undo.ts.
//
// Check: values first (to know which codes, phones and emails to look up), then the branch's rooms, courses,
// teachers, classes and students, then the pure check, then the clash engine for every class that gets
// sessions and the file's classes against each other. Staff's corrections (import_row.corrections, kept on the
// first row of a class) survive a new check while the mapping is unchanged (a new mapping deletes the rows).
//
// Commit (one transaction): refuse unanswered questions, check the override rights and reasons, lock the
// tenant's imports, check again against the stored file and the records as they are now, set the job
// committed, then createClass for each new class (patterns, sessions and its audit entries), then the roster
// service for the students (as the roster screen does), then the row results, summary and audit.
//
// Audit counts: `classesCreated`, `lessonsPlanned`, `placedCount` (the architect's "sessionsCreated" and
// "linkedCount" are dropped by the audit sanitizer because the key names contain "session" and "link").
import { defaultJoinDate } from "@/features/classes/roster-rules";
import { canOverrideMaximum } from "@/features/classes/roster-rules";
import type { ClashOverrideReasonCode, OverrideReasonCode } from "@/lib/audit/actions";
import { can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import type { CheckedRow, CheckSummary, ClassPlan, Problem } from "./check";
import { applyClassFindings } from "./class-clash";
import { checkClassRows, classGroups, MAX_CLASSES_PER_FILE, sessionsFromFor, summarizeClasses, type ClassCheckContext, type ExistingClass } from "./class-check";
import type { ImportCorrections } from "./corrections";
import type { BranchStudent } from "./enrolment-check";
import type { SheetRow } from "./parse";
import type { BranchClass, ClassPlacement, CommitCounts, ImportJob, JobSummary, NewImportedClass, RowOutcome, StoredRow } from "./repository";
import {
  allRows,
  chunks,
  dateIn,
  readJobFile,
  rowView,
  toStoredRow,
  type CheckFailure,
  type ImportDeps,
  type RowActionResult,
} from "./service";

export type ClassOverride = { clashReason?: ClashOverrideReasonCode; capacityReason?: OverrideReasonCode };

type ClassRun = {
  rows: CheckedRow[];
  today: string;
  /** Classes of the branch by lower-case code (the ones the file names). */
  existing: Map<string, BranchClass>;
  lookups: number;
  withCandidates: number;
};

const key = (o: unknown): string => JSON.stringify(o, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** Staff's corrections as stored on the rows. */
export function correctionsOf(rows: readonly Pick<StoredRow, "rowNumber" | "corrections">[]): Map<number, ImportCorrections> {
  const out = new Map<number, ImportCorrections>();
  for (const r of rows) if (r.corrections && Object.keys(r.corrections).length > 0) out.set(r.rowNumber, r.corrections as ImportCorrections);
  return out;
}

/** Rows staff (or the check) skipped: nothing is saved for them. */
const skippedOf = (rows: readonly Pick<StoredRow, "rowNumber" | "action">[]): Set<number> => new Set(rows.filter((r) => r.action === "skip").map((r) => r.rowNumber));

/** Runs every check against the records as they are now. Writes nothing. `skipped` rows take no room, teacher or student time, so nothing clashes with them. */
async function checkClasses(deps: ImportDeps, ctx: PermissionContext, job: ImportJob, rows: readonly SheetRow[], corrections: ReadonlyMap<number, ImportCorrections>, skipped: ReadonlySet<number>): Promise<ClassRun> {
  const mapping = job.mapping!;
  const today = dateIn(await deps.repo.tenantTimeZone(ctx.tenantId), deps.now());
  // Values first, to know what to look up.
  const empty: ClassCheckContext = { today, courses: [], rooms: new Map(), directory: new Map(), matches: [], classes: new Map(), students: [], activeEnrolments: new Map(), closures: [], corrections: new Map() };
  const values = checkClassRows(rows, mapping, empty).map((r) => r.data);
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const classCodes = uniq(values.map((d) => d.classCode));
  const phones = uniq(values.map((d) => d.teacherPhone));
  const emails = uniq(values.map((d) => d.teacherEmail));
  const studentCodes = uniq(values.map((d) => d.studentCode));
  const parentPhones = uniq(values.map((d) => d.parentPhone));

  const courses = await deps.repo.activeCourses(ctx.tenantId, job.branchId);
  const rooms = new Map((await deps.repo.branchRooms(ctx.tenantId, job.branchId)).map((r) => [r.name.toLowerCase(), { id: r.id, capacity: r.capacity }]));
  const closures = await deps.repo.branchClosures(ctx.tenantId, job.branchId);
  const directory = new Map((await deps.repo.teacherDirectory(ctx.tenantId, job.branchId)).map((t) => [t.teacherId, t]));
  // Finding a teacher by phone or email is for the roles that import teachers (app_import_match_teachers refuses the
  // rest). For sales the teacher is matched by name, and a phone or email in the file makes it a question for staff.
  const matches = [];
  const byContact = can(ctx, "write", "teachers", job.branchId);
  for (let i = 0; byContact && i < Math.max(Math.ceil(phones.length / 1000), Math.ceil(emails.length / 1000)); i++) {
    matches.push(...(await deps.repo.matchTeachers(job.branchId, phones.slice(i * 1000, (i + 1) * 1000), emails.slice(i * 1000, (i + 1) * 1000))));
  }
  const existing = new Map<string, BranchClass>();
  for (const batch of chunks(classCodes, 1000)) for (const c of await deps.repo.branchClasses(ctx.tenantId, job.branchId, batch, today)) existing.set(c.code.toLowerCase(), c);
  const found = new Map<string, BranchStudent>();
  const addStudents = (list: BranchStudent[]) => {
    for (const s of list) {
      const known = found.get(s.id);
      found.set(s.id, known ? { ...known, guardianPhones: [...new Set([...known.guardianPhones, ...s.guardianPhones])] } : s);
    }
  };
  for (const batch of chunks(studentCodes, 1000)) addStudents(await deps.repo.branchStudents(ctx.tenantId, job.branchId, batch, []));
  for (const batch of chunks(parentPhones, 1000)) addStudents(await deps.repo.branchStudents(ctx.tenantId, job.branchId, [], batch));
  const students = [...found.values()];
  const activeEnrolments = new Map<string, { enrolmentId: string; courseId: string }[]>();
  for (const e of await deps.repo.activeEnrolmentsOf(ctx.tenantId, job.branchId, students.map((s) => s.id))) {
    activeEnrolments.set(e.studentId, [...(activeEnrolments.get(e.studentId) ?? []), { enrolmentId: e.enrolmentId, courseId: e.courseId }]);
  }

  const known = new Map<string, ExistingClass>([...existing].map(([code, c]) => [code, { ...c, studentIds: new Set(c.studentIds), waitingStudentIds: new Set(c.waitingStudentIds) }]));
  const checkCtx: ClassCheckContext = { today, courses, rooms, directory, matches, classes: known, students, activeEnrolments, closures, corrections };
  const checked = checkClassRows(rows, mapping, checkCtx);

  // The #100 clash checks: new classes with sessions (and their students), and students added to existing classes.
  const planned = checked.flatMap((r) => (!skipped.has(r.rowNumber) && r.data.classPlan && !r.data.classPlan.scheduleLater ? [r.data.classPlan] : []));
  const rosterOf = (code: string) => checked.flatMap((r) => (!skipped.has(r.rowNumber) && r.data.roster && r.data.roster.classCode.toLowerCase() === code.toLowerCase() && !r.data.roster.classId ? [r.data.roster] : []));
  const addTo = new Map<string, { code: string; classId: string; joinedOn: string; enrolmentIds: string[] }>();
  for (const r of checked) {
    const m = r.data.roster;
    if (!m?.classId || skipped.has(r.rowNumber)) continue;
    const cls = existing.get(m.classCode.toLowerCase())!;
    const e = addTo.get(cls.id) ?? { code: m.classCode, classId: cls.id, joinedOn: defaultJoinDate(today, cls.startDate), enrolmentIds: [] };
    e.enrolmentIds.push(m.enrolmentId);
    addTo.set(cls.id, e);
  }
  let rowsOut = checked;
  if (planned.length > 0 || addTo.size > 0) {
    const findings = await deps.repo.classClashes(ctx, { branchId: job.branchId }, {
      planned: planned.map((plan) => ({ code: plan.code, plan, sessionsFrom: sessionsFromFor(plan.startDate, today), studentIds: rosterOf(plan.code).map((m) => m.studentId) })),
      existing: [...addTo.values()],
    });
    rowsOut = applyClassFindings(checked, findings, skipped);
  }
  return {
    rows: rowsOut,
    today,
    existing,
    lookups: phones.length + emails.length + studentCodes.length + parentPhones.length + classCodes.length,
    withCandidates: rowsOut.filter((r) => (r.data.teacherCandidates?.length ?? 0) > 0).length,
  };
}

/** Step 3 for a classes job: stores one import_row per data row (keeping staff's corrections) and the summary. */
export async function runClassCheck(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob,
  rows: readonly SheetRow[],
): Promise<{ ok: true; summary: CheckSummary; notSaved: [] } | CheckFailure> {
  const before = await allRows(deps, ctx, job.id);
  const corrections = correctionsOf(before);
  const run = await checkClasses(deps, ctx, job, rows, corrections, skippedOf(before));
  // A new check keeps what staff chose: a row they skipped stays skipped (the check is run again after a class is skipped, to
  // refresh the clashes between the file's classes), and a clash question they answered "import" stays answered while it is asked.
  const old = new Map(before.map((r) => [r.rowNumber, r.action]));
  const kept = run.rows.map((r) => {
    const was = old.get(r.rowNumber);
    const action = was === "skip" ? "skip" : r.action === null && was === "create" && r.actions.includes("create") ? "create" : r.action;
    return action === r.action ? r : { ...r, action };
  });
  await deps.repo.replaceRows(job, kept.map((r) => ({ ...toStoredRow(r), corrections: corrections.get(r.rowNumber) ?? null })));
  const summary = summarizeClasses(kept);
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
      crossBranchMatches: run.withCandidates,
      lookups: run.lookups,
    },
  });
  return { ok: true, summary, notSaved: [] };
}

/**
 * Chooses what happens to a row of a classes job, with staff's fixes: the weekly slots of a schedule text that
 * could not be read, "schedule later", the class's teacher among the candidates. Saving fixes re-checks the whole
 * file against the records (so the class's group and its clash findings are worked out again); the choices of
 * other classes' rows stay.
 */
export async function chooseClassRow(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob,
  row: StoredRow,
  input: { action: StoredRow["action"] & string; teacherId?: string; corrections?: Record<string, unknown> },
): Promise<RowActionResult | { ok: true; summary?: undefined }> {
  // Taking a skipped new class back: checked again with the fixes it had, because its clashes were left out while it was
  // skipped, and its students (skipped with it) come back with it.
  const takeBack = input.action === "create" && row.action === "skip" && row.data.classPlan !== undefined && input.corrections === undefined && input.teacherId === undefined;
  if (takeBack && !rowView(row, ctx.branchIds, job.kind).actions.includes("create")) return { ok: false, status: 422, reason: "actionNotAllowed" };
  if (!takeBack && input.corrections === undefined && input.teacherId === undefined) {
    if (!rowView(row, ctx.branchIds, job.kind).actions.includes(input.action as never)) return { ok: false, status: 422, reason: "actionNotAllowed" };
    await deps.repo.setRowAction(ctx.tenantId, job.id, row.rowNumber, input.action as never);
    // Skipping a new class skips its students too (they have no class to join, and the save would refuse the file).
    // A class that already exists only gets students: skipping its row skips that row alone.
    if (input.action === "skip" && row.data.scheduleText !== undefined && !row.problems.some((p) => p.code === "classExists")) {
      const file = await readJobFile(deps, job);
      if (!file.ok) return { ok: false, status: 409, reason: file.reason };
      const today = dateIn(await deps.repo.tenantTimeZone(ctx.tenantId), deps.now());
      const groups = classGroups(file.rows, job.mapping!, today);
      if (groups.get(row.rowNumber) === row.rowNumber) {
        for (const other of await allRows(deps, ctx, job.id)) {
          if (other.rowNumber !== row.rowNumber && groups.get(other.rowNumber) === row.rowNumber && other.action !== "skip") {
            await deps.repo.setRowAction(ctx.tenantId, job.id, other.rowNumber, "skip");
          }
        }
      }
    }
    return { ok: true };
  }
  if (input.action === "link" || input.action === "fill") return { ok: false, status: 422, reason: "actionNotAllowed" };
  const fixes: ImportCorrections = { ...((takeBack ? (row.corrections ?? undefined) : input.corrections) as ImportCorrections | undefined) };
  if (input.teacherId !== undefined) {
    if (fixes.teacherId !== undefined && fixes.teacherId !== input.teacherId) return { ok: false, status: 422, reason: "corrections" };
    fixes.teacherId = input.teacherId;
  }
  // The teacher must be one of the candidates the server computed for the class (never a client-chosen id), and active.
  if (!takeBack && fixes.teacherId !== undefined && !row.data.teacherCandidates?.some((c) => c.teacherId === fixes.teacherId && c.isActive)) {
    return { ok: false, status: 422, reason: "teacherNotCandidate" };
  }
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const prev = await allRows(deps, ctx, job.id);
  const today = dateIn(await deps.repo.tenantTimeZone(ctx.tenantId), deps.now());
  const groups = classGroups(file.rows, job.mapping!, today);
  // Fixes belong to the class, kept on its first row.
  if (groups.get(row.rowNumber) !== row.rowNumber) return { ok: false, status: 422, reason: "corrections" };
  const corrections = correctionsOf(prev);
  if (Object.keys(fixes).length > 0) corrections.set(row.rowNumber, fixes);
  else corrections.delete(row.rowNumber);
  // The class being chosen counts again in full; the other skipped rows stay out of the clash checks.
  const skipped = new Set([...skippedOf(prev)].filter((n) => groups.get(n) !== row.rowNumber));
  const run = await checkClasses(deps, ctx, job, file.rows, corrections, skipped);
  const fresh = run.rows.find((r) => r.rowNumber === row.rowNumber);
  if (!fresh || (!takeBack && !fresh.actions.includes(input.action as never))) return { ok: false, status: 422, reason: "actionNotAllowed" };
  const before = new Map(prev.map((r) => [r.rowNumber, r]));
  const stored = run.rows.map((r) => {
    const old = before.get(r.rowNumber);
    const sameClass = groups.get(r.rowNumber) === row.rowNumber;
    let action = r.action;
    // A class taken back that now clashes keeps its open question (or error): staff have not seen it yet.
    if (r.rowNumber === row.rowNumber) action = takeBack ? r.action : (input.action as never);
    else if (!sameClass && old?.action != null && r.actions.includes(old.action)) action = old.action;
    return { ...toStoredRow({ ...r, action }), corrections: corrections.get(r.rowNumber) ?? null };
  });
  await deps.repo.replaceRows(job, stored);
  return { ok: true };
}

/** What a row of a classes job means for the commit, without ids that depend on who is looking. */
function signature(r: { problems: readonly Problem[]; data: CheckedRow["data"] }): string {
  const problems = r.problems
    .map((p) => [p.code, p.level, p.field ?? "", p.otherRow ?? "", p.value ?? "", p.studentCode ?? ""].join(":"))
    .sort()
    .join("|");
  const candidates = (r.data.teacherCandidates ?? []).map((c) => `${c.teacherId}:${c.isActive}:${c.matchedOn.join("+")}`).join(",");
  return `${problems}#${candidates}#${key(r.data.classPlan ?? null)}#${key(r.data.roster ?? null)}`;
}

export type ClassCommitResult =
  | { ok: true; counts: CommitCounts }
  | CheckFailure
  | { ok: false; status: 409; reason: "checkChanged" }
  | { ok: false; status: 422; reason: "blocking" | "nothingToImport" | "reasonRequired" };

const forbidden = (ctx: PermissionContext, branchId: string) => new ForbiddenError({ ctx, action: "write", resource: "classes", branchId, reason: "role", entity: { type: "import_job" } });

/**
 * Step 4 for a classes job, called by commitImport() once the job is locked. Throws what `conflict()` builds when
 * a record changed under the commit (the engine or a service refused what the check had allowed).
 */
export async function commitClassImport(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob & { summary: JobSummary },
  override: ClassOverride | undefined,
  conflict: () => Error,
): Promise<ClassCommitResult> {
  const stored = await allRows(deps, ctx, job.id);
  if (stored.some((r) => r.action === null)) return { ok: false, status: 422, reason: "blocking" };
  const toImport = stored.filter((r) => r.action === "create");
  if (toImport.length === 0) return { ok: false, status: 422, reason: "nothingToImport" };
  for (const r of toImport) {
    if (!rowView(r, ctx.branchIds, job.kind).actions.includes("create")) return { ok: false, status: 409, reason: "checkChanged" };
  }
  // A student placed in a new class whose own row staff skipped has no class to join.
  const created = new Set(toImport.flatMap((r) => (r.data.classPlan ? [r.data.classPlan.code.toLowerCase()] : [])));
  if (created.size > MAX_CLASSES_PER_FILE) return { ok: false, status: 422, reason: "blocking" };
  if (toImport.some((r) => r.data.roster && !r.data.roster.classId && !created.has(r.data.roster.classCode.toLowerCase()))) return { ok: false, status: 422, reason: "blocking" };

  // Teacher and student clashes: only the roles of schedule.clash_override_roles go on, with one reason for the file.
  // Past a class maximum: owner or branch manager, with a reason (as the roster screen).
  const asked = (...codes: string[]) => toImport.some((r) => r.problems.some((p) => codes.includes(p.code)));
  if (asked("teacherClash", "studentClash")) {
    if (!(await deps.repo.clashOverrideRoles()).includes(ctx.role)) throw forbidden(ctx, job.branchId);
    if (!override?.clashReason) return { ok: false, status: 422, reason: "reasonRequired" };
  }
  if (asked("overClassMax")) {
    if (!canOverrideMaximum(ctx.role)) throw forbidden(ctx, job.branchId);
    if (!override?.capacityReason) return { ok: false, status: 422, reason: "reasonRequired" };
  }

  await deps.repo.lockTenantImports(ctx.tenantId);
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const fresh = await checkClasses(deps, ctx, job, file.rows, correctionsOf(stored), skippedOf(stored));
  const freshByRow = new Map(fresh.rows.map((r) => [r.rowNumber, r]));
  if (freshByRow.size !== stored.length) return { ok: false, status: 409, reason: "checkChanged" };
  // Skipped rows save nothing, so only the rows to import must read the same as in the check.
  for (const r of toImport) {
    const now = freshByRow.get(r.rowNumber);
    if (!now || signature(now) !== signature(r)) return { ok: false, status: 409, reason: "checkChanged" };
  }

  // From here on everything is written; any failure rolls the whole transaction back.
  if (!(await deps.repo.setJobCommitted(ctx.tenantId, job.id))) return { ok: false, status: 409, reason: "notEditable" };

  // 1. The classes, in file order.
  const planRows = toImport.filter((r) => r.data.classPlan);
  const newClasses: NewImportedClass[] = planRows.map((r) => ({
    rowNumber: r.rowNumber,
    plan: r.data.classPlan as ClassPlan,
    sessionsFrom: sessionsFromFor(r.data.classPlan!.startDate, fresh.today),
    clashReason: r.problems.some((p) => p.code === "teacherClash") ? (override?.clashReason ?? null) : null,
  }));
  const made = await deps.repo.insertClasses(ctx, job, newClasses);
  if (!made.ok) throw conflict();
  const madeByCode = new Map(made.classes.map((c, i) => [newClasses[i].plan.code.toLowerCase(), c]));

  // 2. The students, class by class, from the first planned day (never back in time).
  const rosterRows = toImport.filter((r) => r.data.roster);
  const groups = new Map<string, ClassPlacement>();
  for (const r of rosterRows) {
    const m = r.data.roster!;
    const code = m.classCode.toLowerCase();
    const mine = madeByCode.get(code);
    const cls = m.classId ? fresh.existing.get(code) : undefined;
    const classId = m.classId ? m.classId : mine!.id;
    const joinedOn = m.classId ? defaultJoinDate(fresh.today, cls!.startDate) : (mine!.firstDate ?? defaultJoinDate(fresh.today, madeStart(newClasses, code)));
    const g = groups.get(classId) ?? { classId, joinedOn, enrolmentIds: [], capacityReason: null, clashReason: null };
    g.enrolmentIds.push(m.enrolmentId);
    if (r.problems.some((p) => p.code === "overClassMax")) g.capacityReason = override?.capacityReason ?? null;
    if (r.problems.some((p) => p.code === "studentClash")) g.clashReason = override?.clashReason ?? null;
    groups.set(classId, g);
  }
  const placed = await deps.repo.placeStudents(ctx, job, [...groups.values()]);
  if (!placed.ok) throw conflict();
  const placeOf = new Map(placed.places.map((p) => [p.enrolmentId, p.classEnrolmentId]));

  // 3. Row results.
  const outcomes: RowOutcome[] = [];
  for (const r of toImport) {
    const m = r.data.roster;
    const classId = r.data.classPlan ? madeByCode.get(r.data.classPlan.code.toLowerCase())!.id : m!.classId ? m!.classId : madeByCode.get(m!.classCode.toLowerCase())!.id;
    const classEnrolmentId = m ? (placeOf.get(m.enrolmentId) ?? null) : null;
    if (m && !classEnrolmentId) throw conflict();
    outcomes.push({
      rowNumber: r.rowNumber,
      status: "imported",
      studentId: null,
      guardianId: null,
      classId,
      classEnrolmentId,
      undoData: { ...(r.data.classPlan ? { createdClass: true } : {}), ...(m ? { placed: true } : {}) },
    });
  }
  for (const r of stored) if (r.action === "skip") outcomes.push({ rowNumber: r.rowNumber, status: "skipped", studentId: null, guardianId: null, undoData: null });
  await deps.repo.writeRowOutcomes(ctx.tenantId, job.id, outcomes);

  const lessonsPlanned = made.classes.reduce((n, c) => n + c.lessonsPlanned, 0);
  const counts: CommitCounts = {
    created: made.classes.length,
    filled: 0,
    skipped: stored.length - toImport.length,
    familiesCreated: 0,
    familiesReused: 0,
    classesCreated: made.classes.length,
    lessonsPlanned,
    placedCount: placed.places.length,
  };
  await deps.repo.setCommitSummary(ctx.tenantId, job.id, { ...job.summary, committed: counts });
  await deps.audit({
    action: "import.committed",
    jobId: job.id,
    branchId: job.branchId,
    metadata: {
      created: counts.created,
      filled: 0,
      skipped: counts.skipped,
      familiesCreated: 0,
      familiesReused: 0,
      lookups: fresh.lookups,
      kind: job.kind,
      classesCreated: counts.classesCreated,
      lessonsPlanned,
      placedCount: counts.placedCount,
    },
  });
  return { ok: true, counts };
}

const madeStart = (classes: readonly NewImportedClass[], code: string) => classes.find((c) => c.plan.code.toLowerCase() === code)!.plan.startDate;
