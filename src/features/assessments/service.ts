// Class test sheets and scores (issue #173, slice B; migration 0116; architecture.md "Migrated:
// class test sheets and scores"). Rules:
// - Sheets: one test of a class (mid- or end-of-course) on a day, with a top score and a free
//   scale label (defaults row 73). Read by the student-records roles of the branch (owner, branch
//   managers, accountants, sales) and by the teachers of the class; HR reads none (403). A class
//   the user cannot see, or whose tests they may not read (another teacher's), is `not_found`.
// - Who writes (roles.md "Teacher: scores"; permission resource `class_assessments`): the owner,
//   branch managers and a teacher of the class add sheets; a teacher changes or deletes only a
//   sheet they created. Results (score, level, comment per student) follow 0063's rules, which
//   the database enforces (`app_can_write_assessment`, `app_can_change_assessment`): a teacher
//   never changes a result entered by someone else (that row shows `canWrite: false`).
// - The result copies its sheet (kind, class, day, top score, scale): the database keeps it equal
//   (assessment_class_assessment_fk), so changing a sheet changes every result in one statement and
//   a top score below a stored score is refused (23514), and a sheet with results cannot be deleted.
// - Scores are exact decimals read with ./score; there is no floating point on a score. A score
//   outside 0..top is refused here (field error) and by assessment_score_check (AC2).
// - Save (AC1): one transaction savepoint inserts, updates (version check) and deletes the rows of
//   the form and writes one `class_assessment.results_saved` entry with counts only; a repeated
//   save writes nothing. Audit entries never hold a score, level, comment, scale label or student.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { assessment, classAssessment, schoolClass, type ClassAssessmentKind, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import {
  checkResultRow,
  checkSheetFields,
  createSheetSchema,
  deleteSheetSchema,
  planResults,
  saveResultsSchema,
  updateSheetSchema,
  type CheckedResult,
  type StoredResult,
} from "./schema";
import { canonicalDecimal, storedCents } from "./score";

export type AssessmentDeps = { tx: Tx; request?: AuditRequest };

const entity = (classId?: string) => ({ entity: { type: "class" as const, id: classId }, ownRows: true });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

export type SheetItem = {
  id: string;
  classId: string;
  branchId: string;
  kind: ClassAssessmentKind;
  /** `YYYY-MM-DD`. */
  assessedOn: string;
  /** Canonical decimal text ("10.00"). */
  maxScore: string;
  scale: string;
  version: number;
  /** Results entered so far. */
  resultCount: number;
  /** Whether this user may change or delete the sheet (the database decides; this is the same rule). */
  canChange: boolean;
};

export type ClassForAssessments = {
  id: string;
  branchId: string;
  code: string;
  name: string;
  /** Whether this user may add a sheet to the class. */
  canAdd: boolean;
};

/** The class as the user sees it, with whether they may read and add class tests; null = not found. */
export async function getClassForAssessments(tx: Tx, ctx: PermissionContext, classId: string): Promise<ClassForAssessments | null> {
  authorize(ctx, "read", "class_assessments", null, entity(classId));
  const [row] = await tx
    .select({
      id: schoolClass.id,
      branchId: schoolClass.branchId,
      code: schoolClass.code,
      name: schoolClass.name,
      canRead: sql<boolean>`coalesce(app_can_read_class_assessment(${schoolClass.id}), false)`,
      canWrite: sql<boolean>`coalesce(app_can_write_class_assessment(${schoolClass.id}), false)`,
    })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  if (!row || !row.canRead || !can(ctx, "read", "class_assessments", row.branchId, { ownRows: true })) return null;
  return {
    id: row.id,
    branchId: row.branchId,
    code: row.code,
    name: row.name,
    canAdd: row.canWrite && can(ctx, "write", "class_assessments", row.branchId, { ownRows: true }),
  };
}

const sheetColumns = {
  id: classAssessment.id,
  classId: classAssessment.classId,
  branchId: classAssessment.branchId,
  kind: classAssessment.kind,
  assessedOn: classAssessment.assessedOn,
  maxScore: classAssessment.maxScore,
  scale: classAssessment.scale,
  version: classAssessment.version,
  createdBy: classAssessment.createdBy,
};

function toItem(ctx: PermissionContext, r: { id: string; classId: string; branchId: string; kind: ClassAssessmentKind; assessedOn: string; maxScore: string; scale: string; version: number; createdBy: string }, resultCount: number): SheetItem {
  const manager = ctx.role === "owner" || ctx.role === "branch_manager";
  return {
    id: r.id,
    classId: r.classId,
    branchId: r.branchId,
    kind: r.kind,
    assessedOn: r.assessedOn,
    maxScore: canonicalDecimal(r.maxScore)!,
    scale: r.scale,
    version: r.version,
    resultCount,
    canChange: can(ctx, "write", "class_assessments", r.branchId, { ownRows: true }) && (manager || r.createdBy === ctx.userId),
  };
}

/** The class's test sheets, newest first. Empty when the user may not read them (the caller checks the class first). */
export async function listSheets(tx: Tx, ctx: PermissionContext, classId: string): Promise<SheetItem[]> {
  authorize(ctx, "read", "class_assessments", null, entity(classId));
  const rows = await tx
    .select({
      ...sheetColumns,
      // Written out (not column objects): inside a one-table select drizzle drops the table name, which would bind to `a`.
      resultCount: sql<number>`(select count(*)::int from assessment a where a.tenant_id = class_assessment.tenant_id and a.class_assessment_id = class_assessment.id)`,
    })
    .from(classAssessment)
    .where(and(eq(classAssessment.tenantId, ctx.tenantId), eq(classAssessment.classId, classId)))
    .orderBy(desc(classAssessment.assessedOn), desc(classAssessment.createdAt), asc(classAssessment.id));
  return rows.map((r) => toItem(ctx, r, r.resultCount));
}

export type SheetRow = {
  studentId: string;
  studentCode: string;
  fullName: string;
  /** On the class roster on the test day; false for a student who left but has a result. */
  onRoster: boolean;
  assessmentId: string | null;
  /** Canonical decimal text, or null. */
  score: string | null;
  level: string | null;
  comment: string | null;
  version: number | null;
  /** Whether this user may enter or change this result. */
  canWrite: boolean;
};

export type SheetView = {
  sheet: SheetItem;
  cls: { id: string; code: string; name: string };
  rows: SheetRow[];
  /** At least one row can be written by this user. */
  canSave: boolean;
};

type SheetFunctionRow = {
  student_id: string;
  student_code: string | null;
  full_name: string | null;
  on_roster: boolean;
  assessment_id: string | null;
  score: string | null;
  level: string | null;
  teacher_comment: string | null;
  version: number | null;
  can_write: boolean;
};

async function loadSheet(tx: Tx, ctx: PermissionContext, sheetId: string) {
  const [row] = await tx
    .select({ ...sheetColumns, classCode: schoolClass.code, className: schoolClass.name })
    .from(classAssessment)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classAssessment.tenantId), eq(schoolClass.id, classAssessment.classId)))
    .where(and(eq(classAssessment.tenantId, ctx.tenantId), eq(classAssessment.id, sheetId)));
  return row ?? null;
}

async function sheetRows(tx: Tx, sheetId: string): Promise<SheetRow[]> {
  const rows = (await tx.execute(sql`select * from app_class_assessment_sheet(${sheetId}::uuid)`)) as unknown as SheetFunctionRow[];
  return rows.map((r) => ({
    studentId: r.student_id,
    studentCode: r.student_code ?? "",
    fullName: r.full_name ?? "",
    onRoster: r.on_roster,
    assessmentId: r.assessment_id,
    score: canonicalDecimal(r.score),
    level: r.level,
    comment: r.teacher_comment,
    version: r.version,
    canWrite: r.can_write,
  }));
}

/** One sheet with its score rows (the function reads the roster on the test day); null = not found. */
export async function getSheet(tx: Tx, ctx: PermissionContext, sheetId: string): Promise<SheetView | null> {
  authorize(ctx, "read", "class_assessments", null, entity());
  // Read under row security first: another branch's, center's or teacher's sheet is not found.
  const s = await loadSheet(tx, ctx, sheetId);
  if (!s || !can(ctx, "read", "class_assessments", s.branchId, { ownRows: true })) return null;
  const [{ n }] = (await tx.execute(
    sql`select count(*)::int as n from assessment where tenant_id = ${ctx.tenantId} and class_assessment_id = ${s.id}`,
  )) as unknown as { n: number }[];
  const rows = await sheetRows(tx, s.id);
  return {
    sheet: toItem(ctx, s, n),
    cls: { id: s.classId, code: s.classCode, name: s.className },
    rows,
    canSave: rows.some((r) => r.canWrite) && can(ctx, "write", "class_assessments", s.branchId, { ownRows: true }),
  };
}

export type SheetSaved = { id: string };

/** Adds a test sheet to a class (AC1). */
export async function createSheet(deps: AssessmentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<SheetSaved>> {
  authorize(ctx, "write", "class_assessments", null, entity());
  const parsed = createSheetSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: zodFields(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const cls = await getClassForAssessments(tx, ctx, input.classId.toLowerCase());
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "class_assessments", cls.branchId, entity(cls.id));
  // A class the user reads but may not add tests to (e.g. a class of another teacher is not read at all).
  if (!cls.canAdd) throw new ForbiddenError({ ctx, action: "write", resource: "class_assessments", branchId: cls.branchId, reason: "own", entity: entity(cls.id).entity });
  const checked = checkSheetFields(input);
  if (!checked.ok) return fail("validation.invalid", { fields: checked.fields });
  const v = checked.value;
  try {
    const id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(classAssessment)
        .values({
          tenantId: ctx.tenantId,
          branchId: cls.branchId,
          classId: cls.id,
          createdBy: ctx.userId, // stamped by the database (class_assessment_stamp)
          kind: v.kind,
          assessedOn: v.assessedOn,
          maxScore: v.maxScore,
          scale: v.scale,
        })
        .returning({ id: classAssessment.id });
      await writeAudit(sp, {
        action: "class_assessment.created",
        entityType: "class_assessment",
        entityId: row.id,
        branchId: cls.branchId,
        metadata: auditSheet(cls.id, v),
        request: deps.request,
      });
      return row.id;
    });
    return ok({ id });
  } catch (e) {
    if (pgError(e).code === "42501") throw forbidden(ctx, cls.branchId, cls.id);
    throw e;
  }
}

/** Changes a sheet's kind, day, top score or scale; every result follows (the database copies it). */
export async function updateSheet(deps: AssessmentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<SheetSaved>> {
  authorize(ctx, "write", "class_assessments", null, entity());
  const parsed = updateSheetSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: zodFields(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const id = input.id.toLowerCase();
  const before = await loadSheet(tx, ctx, id);
  if (!before || !can(ctx, "read", "class_assessments", before.branchId, { ownRows: true })) return fail("not_found");
  authorize(ctx, "write", "class_assessments", before.branchId, entity(before.classId));
  const checked = checkSheetFields(input);
  if (!checked.ok) return fail("validation.invalid", { fields: checked.fields });
  const v = checked.value;
  const fields: ("kind" | "assessedOn" | "maxScore" | "scale")[] = [];
  if (before.kind !== v.kind) fields.push("kind");
  if (before.assessedOn !== v.assessedOn) fields.push("assessedOn");
  if (storedCents(before.maxScore) !== storedCents(v.maxScore)) fields.push("maxScore");
  if (before.scale !== v.scale) fields.push("scale");
  if (before.version !== input.version) return fail("conflict.stale");
  if (fields.length === 0) return ok({ id });
  try {
    await tx.transaction(async (sp) => {
      const updated = await sp
        .update(classAssessment)
        .set({ kind: v.kind, assessedOn: v.assessedOn, maxScore: v.maxScore, scale: v.scale, version: sql`${classAssessment.version} + 1` })
        .where(and(eq(classAssessment.tenantId, ctx.tenantId), eq(classAssessment.id, id), eq(classAssessment.version, input.version)))
        .returning({ id: classAssessment.id });
      // The row is visible (read above) and the version is current: the update policy refused it
      // (a teacher changing another's sheet) or someone changed it in between.
      if (updated.length !== 1) throw new Refused();
      await writeAudit(sp, {
        action: "class_assessment.updated",
        entityType: "class_assessment",
        entityId: id,
        branchId: before.branchId,
        metadata: { ...auditSheet(before.classId, v), fields },
        request: deps.request,
      });
    });
  } catch (e) {
    if (e instanceof Refused) return afterRefusedWrite(tx, ctx, id, input.version, before.branchId, before.classId);
    const c = pgError(e);
    // A score above the new top score (assessment_score_check) stops the whole change.
    if (c.code === "23514" && c.constraint_name === "assessment_score_check") {
      return fail("assessments.max_below_scores", { fields: { maxScore: "assessments.max_below_scores" } });
    }
    if (c.code === "42501") throw forbidden(ctx, before.branchId, before.classId);
    throw e;
  }
  return ok({ id });
}

/** Deletes a sheet that has no results yet. */
export async function deleteSheet(deps: AssessmentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ classId: string }>> {
  authorize(ctx, "write", "class_assessments", null, entity());
  const parsed = deleteSheetSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const id = parsed.data.id.toLowerCase();
  const before = await loadSheet(tx, ctx, id);
  if (!before || !can(ctx, "read", "class_assessments", before.branchId, { ownRows: true })) return fail("not_found");
  authorize(ctx, "write", "class_assessments", before.branchId, entity(before.classId));
  try {
    await tx.transaction(async (sp) => {
      const deleted = await sp
        .delete(classAssessment)
        .where(and(eq(classAssessment.tenantId, ctx.tenantId), eq(classAssessment.id, id)))
        .returning({ id: classAssessment.id });
      if (deleted.length !== 1) throw new Refused();
      await writeAudit(sp, {
        action: "class_assessment.deleted",
        entityType: "class_assessment",
        entityId: id,
        branchId: before.branchId,
        metadata: auditSheet(before.classId, { kind: before.kind, assessedOn: before.assessedOn, maxScore: before.maxScore }),
        request: deps.request,
      });
    });
  } catch (e) {
    if (e instanceof Refused) throw forbidden(ctx, before.branchId, before.classId);
    const c = pgError(e);
    // A sheet with results is not deleted (assessment_class_assessment_fk, NO ACTION).
    if (c.code === "23503") return fail("assessments.has_results");
    if (c.code === "42501") throw forbidden(ctx, before.branchId, before.classId);
    throw e;
  }
  return ok({ classId: before.classId });
}

export type ResultsSaved = { added: number; changed: number; removed: number; view: SheetView };

/** Saves the score sheet: one row per student with score, level and comment (AC1, AC2). */
export async function saveResults(deps: AssessmentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ResultsSaved>> {
  authorize(ctx, "write", "class_assessments", null, entity());
  const parsed = saveResultsSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: zodFields(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const sheetId = input.sheetId.toLowerCase();
  const sheet = await loadSheet(tx, ctx, sheetId);
  if (!sheet || !can(ctx, "read", "class_assessments", sheet.branchId, { ownRows: true })) return fail("not_found");
  // Two saves of one sheet queue here (until the transaction ends), so the second one reads the first
  // one's rows. Not FOR UPDATE on the sheet: a teacher may not update a sheet the owner made, and
  // that lock would hide it from them.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`class_assessment:${sheet.id}`}, 0))`);
  authorize(ctx, "write", "class_assessments", sheet.branchId, entity(sheet.classId));
  const maxScore = canonicalDecimal(sheet.maxScore)!;

  const stored = await sheetRows(tx, sheet.id);
  const byStudent = new Map(stored.map((r) => [r.studentId, r]));
  const ids = new Set<string>();
  const fields: Record<string, ErrorCode> = {};
  const checked: CheckedResult[] = [];
  for (const row of input.rows) {
    const studentId = row.studentId.toLowerCase();
    if (ids.has(studentId)) return fail("validation.invalid");
    ids.add(studentId);
    // A student who is neither on the roster nor holding a result: the roster changed meanwhile.
    if (!byStudent.has(studentId)) return fail("conflict.stale");
    const c = checkResultRow({ ...row, studentId, assessmentId: row.assessmentId?.toLowerCase() ?? null }, maxScore);
    if (!c.ok) Object.assign(fields, c.fields);
    else checked.push(c.value);
  }
  // AC2: any score outside the scale refuses the whole save, with the rows named.
  if (Object.keys(fields).length > 0) {
    return fail("validation.invalid", { fields, meta: { max: maxScore } });
  }

  const storedResults = new Map<string, StoredResult>();
  for (const r of stored) {
    if (r.assessmentId && r.version !== null) {
      storedResults.set(r.studentId, { assessmentId: r.assessmentId, version: r.version, score: r.score, level: r.level, comment: r.comment });
    }
  }
  const plan = planResults(checked, storedResults);
  if (plan.stale.length > 0) return fail("conflict.stale");
  // A change to a result this user may not write (another's, or an unreadable row) is refused.
  const touched = [...plan.inserts.map((r) => r.studentId), ...plan.updates.map((r) => r.studentId), ...plan.deletes.map((r) => r.studentId)];
  if (touched.some((id) => !byStudent.get(id)!.canWrite)) throw forbidden(ctx, sheet.branchId, sheet.classId);

  if (touched.length > 0) {
    try {
      await tx.transaction(async (sp) => {
        if (plan.inserts.length > 0) {
          await sp.insert(assessment).values(
            plan.inserts.map((r) => ({
              tenantId: ctx.tenantId,
              branchId: sheet.branchId,
              studentId: r.studentId,
              enteredBy: ctx.userId, // stamped by the database (assessment_stamp)
              kind: sheet.kind,
              classId: sheet.classId,
              classAssessmentId: sheet.id,
              assessedOn: sheet.assessedOn,
              maxScore: sheet.maxScore,
              scale: sheet.scale,
              score: r.score,
              level: r.level,
              teacherComment: r.comment,
            })),
          );
        }
        for (const u of plan.updates) {
          const rows = await sp
            .update(assessment)
            .set({ score: u.score, level: u.level, teacherComment: u.comment, version: sql`${assessment.version} + 1` })
            .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.id, u.assessmentId), eq(assessment.version, u.version)))
            .returning({ id: assessment.id });
          if (rows.length !== 1) throw new Refused();
        }
        for (const d of plan.deletes) {
          const rows = await sp
            .delete(assessment)
            .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.id, d.assessmentId), eq(assessment.version, d.version)))
            .returning({ id: assessment.id });
          if (rows.length !== 1) throw new Refused();
        }
        await writeAudit(sp, {
          action: "class_assessment.results_saved",
          entityType: "class_assessment",
          entityId: sheet.id,
          branchId: sheet.branchId,
          metadata: {
            ...auditSheet(sheet.classId, { kind: sheet.kind, assessedOn: sheet.assessedOn, maxScore: sheet.maxScore }),
            addedCount: plan.inserts.length,
            changedCount: plan.updates.length,
            removedCount: plan.deletes.length,
          },
          request: deps.request,
        });
      });
    } catch (e) {
      // A row changed or hid between the read and the write.
      if (e instanceof Refused) return fail("conflict.stale");
      const c = pgError(e);
      if (c.code === "23514" && c.constraint_name === "assessment_score_check") {
        // The screen's check passed but the database refused (the top score changed meanwhile): name the rows written with a score.
        const fields: Record<string, ErrorCode> = {};
        for (const r of [...plan.inserts, ...plan.updates]) if (r.score !== null) fields[`${r.studentId}.score`] = "assessments.score_above_max";
        return fail("validation.invalid", { fields, meta: { max: maxScore } });
      }
      if (c.code === "23514" && c.constraint_name === "assessment_student_branch") {
        // An owner or branch manager scoring a student whose current branch is not the class's: name the new rows.
        const fields: Record<string, ErrorCode> = {};
        for (const r of plan.inserts) fields[`${r.studentId}.score`] = "assessments.student_branch";
        return fail("assessments.student_branch", { fields });
      }
      if (c.code === "23505") return fail("assessments.already_entered");
      if (c.code === "42501") throw forbidden(ctx, sheet.branchId, sheet.classId);
      throw e;
    }
  }
  const view = await getSheet(tx, ctx, sheet.id);
  if (!view) return fail("not_found");
  return ok({ added: plan.inserts.length, changed: plan.updates.length, removed: plan.deletes.length, view });
}

export type StudentAssessment = {
  id: string;
  kind: "placement" | "mid_course" | "end_of_course";
  /** `YYYY-MM-DD`. */
  assessedOn: string;
  classCode: string | null;
  className: string | null;
  /** Canonical decimal text, or null. */
  score: string | null;
  maxScore: string | null;
  scale: string | null;
  level: string | null;
  comment: string | null;
};

/**
 * A student's results, newest first, for the profile (AC3). Row security returns them to the
 * student-records roles of the branch only (HR, other branches and centers get none); the profile
 * page refuses HR and teachers before this runs.
 */
export async function listStudentAssessments(tx: Tx, ctx: PermissionContext, studentId: string): Promise<StudentAssessment[]> {
  authorize(ctx, "read", "class_assessments", null, entity());
  // roles.md: placement results and the profile belong to the student-records roles. A teacher (the
  // map lets teachers read class sheets) gets only the class results of classes they teach.
  const teacherOnly = ctx.role === "teacher";
  const rows = await tx
    .select({
      id: assessment.id,
      kind: assessment.kind,
      assessedOn: assessment.assessedOn,
      classCode: schoolClass.code,
      className: schoolClass.name,
      score: assessment.score,
      maxScore: assessment.maxScore,
      scale: assessment.scale,
      level: assessment.level,
      comment: assessment.teacherComment,
    })
    .from(assessment)
    .leftJoin(schoolClass, and(eq(schoolClass.tenantId, assessment.tenantId), eq(schoolClass.id, assessment.classId)))
    .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.studentId, studentId), inArray(assessment.kind, teacherOnly ? ["mid_course", "end_of_course"] : ["placement", "mid_course", "end_of_course"]),
      teacherOnly ? sql`public.app_teacher_teaches_class(${assessment.classId})` : undefined,
    ))
    .orderBy(desc(assessment.assessedOn), desc(assessment.createdAt), asc(assessment.id));
  return rows.map((r) => ({ ...r, score: canonicalDecimal(r.score), maxScore: canonicalDecimal(r.maxScore) }));
}

/** A write the database hid or refused without an error (0 rows). */
class Refused extends Error {
  constructor() {
    super("assessments: write refused or stale");
    this.name = "Refused";
  }
}

function forbidden(ctx: PermissionContext, branchId: string, classId: string) {
  return new ForbiddenError({ ctx, action: "write", resource: "class_assessments", branchId, reason: "own", entity: { type: "class", id: classId } });
}

/**
 * A sheet write changed no row: the sheet is still readable here, so either someone saved it first
 * (stale) or the user may not change it (another's sheet: 403).
 */
async function afterRefusedWrite(tx: Tx, ctx: PermissionContext, id: string, version: number, branchId: string, classId: string): Promise<Result<SheetSaved>> {
  const now = await loadSheet(tx, ctx, id);
  if (!now) return fail("not_found");
  if (now.version !== version) return fail("conflict.stale");
  throw forbidden(ctx, branchId, classId);
}

/** Audit metadata of a sheet (never a result, a scale label or a student). `maxScore` is the sheet's top as canonical decimal text (never a float). */
function auditSheet(classId: string, v: { kind: ClassAssessmentKind; assessedOn: string; maxScore: string }) {
  return { classId, kind: v.kind, assessedOn: v.assessedOn, maxScore: canonicalDecimal(v.maxScore)! };
}

function zodFields(error: import("zod").ZodError): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    if (out[key]) continue;
    out[key] = /^[a-z_]+\.[a-z_]+$/.test(issue.message) ? (issue.message as ErrorCode) : "validation.invalid";
  }
  return out;
}
