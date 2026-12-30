// Merging duplicate records (issue #171, slice A; architecture.md "Migrated: merging duplicate records";
// defaults rows 16, 74, 372-376). Rules, all checked again by the database (migration 0153):
// - Who: the owner and branch managers, both records (and every child of a parent) in their branches.
//   A branch manager's merge is refused (record_merge.other_branch_rows, shown before confirming as a
//   blocking conflict) when the merged record has rows at a branch they do not hold (a transferred
//   student's old enrolments, messages, referrals); the owner merges those (defaults.md, #171 review).
//   Sales, accountants, HR and teachers get an audited 403 before any record is looked up (AC4). A record
//   outside the user's branches or another center's looks the same as a missing one: 403 (AC4).
// - What moves and what stays is the database's (app_merge_students / app_merge_parents): one transaction,
//   money rows untouched, the merged record archived. Nothing here writes a student or parent column.
// - Audit: student.merged | guardian.merged, entity = the kept record, metadata = merge id, merged id and the
//   names of the fields taken from the merged record; never values.
// Callers check the FEATURE_RECORD_MERGE flag (the actions and pages); the database part is always in place.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { studentFieldValues } from "@/features/student-fields/service";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { GUARDIAN_MERGE_FIELDS, STUDENT_MERGE_FIELDS, type GuardianMergeField, type StudentMergeField } from "@/lib/audit/actions";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { normalizeVnPhone } from "@/lib/phone";
import { listStudents } from "@/modules/records/students";
import { candidatesSchema, listMergesSchema, mergeGuardiansSchema, mergeStudentsSchema, previewSchema } from "./form";
import type {
  GuardianCandidate,
  GuardianMergePreview,
  GuardianMergeResult,
  MergeConflict,
  MergeCounts,
  MergeFieldRow,
  MergeHistoryItem,
  StudentCandidate,
  StudentMergePreview,
  StudentMergeResult,
} from "./types";

export type MergeDeps = { tx: Tx; request?: AuditRequest };

type PgError = { code?: string; constraint_name?: string; constraint?: string; detail?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const forbid = (ctx: PermissionContext, action: "read" | "write", branchId: string | null, type: "student" | "guardian", id: string | null) =>
  new ForbiddenError({ ctx, action, resource: "record_merge", branchId, reason: branchId ? "branch" : "role", entity: { type, id } });

/**
 * The database's refusals of a merge, as answers (the error mapping of the contract). 42501 (role rule or
 * row security: a record outside the branches, another center's, a missing one) throws the ForbiddenError
 * built by `forbidden()`, so it is audited as a 403; anything unknown returns null (rethrow).
 */
export function mapMergeError(err: unknown, forbidden: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  const constraint = c.constraint_name ?? c.constraint;
  if (c.code === "42501") throw forbidden();
  if (c.code === "40001") return fail("conflict.stale");
  if (c.code === "22023" && constraint === "record_merge_input") return fail("validation.invalid");
  if (c.code === "23514") {
    switch (constraint) {
      case "student_merge_not_found":
      case "guardian_merge_not_found":
        throw forbidden();
      case "student_merge_already_merged":
      case "guardian_merge_already_merged":
        return fail("record_merge.already_merged");
      case "student_merge_branch_mismatch":
        return fail("record_merge.branch_mismatch");
      case "student_merge_same_class":
        return fail("record_merge.same_class", c.detail ? { details: { classId: c.detail } } : {});
      case "student_merge_both_referred":
        return fail("record_merge.both_referred");
      case "student_merge_other_branch_rows":
      case "guardian_merge_other_branch_rows":
        return fail("record_merge.other_branch_rows");
      case "guardian_merge_phone_choice":
        return fail("validation.invalid", { fields: { phone: "record_merge.phone_required" } });
      case "student_merged_target":
      case "guardian_merged_target":
      case "student_merged_final":
      case "guardian_merged_final":
        return fail("record_merge.record_merged", c.detail ? { details: { mergedIntoId: c.detail } } : {});
    }
  }
  return null;
}

type ConflictRow = { code: string; severity: MergeConflict["severity"]; ref_id: string | null };
const toConflicts = (rows: ConflictRow[]): MergeConflict[] => rows.map((r) => ({ code: r.code, severity: r.severity, refId: r.ref_id }));
const canConfirm = (conflicts: MergeConflict[]) => !conflicts.some((c) => c.severity === "block");

type StudentRow = {
  id: string;
  version: number;
  student_code: string;
  full_name: string;
  status: StudentMergePreview["kept"]["status"];
  branch_id: string;
  date_of_birth: string | null;
  school: string | null;
  grade: string | null;
  level: string | null;
  learning_goal: string | null;
  lead_source: string | null;
  phone: string | null;
  message_recipient: string;
  portal_access: boolean;
};

const STUDENT_COLUMNS = sql`s.id::text, s.version::int, s.student_code, s.full_name, s.status, s.branch_id::text, s.date_of_birth::text,
  s.school, s.grade, s.level, s.learning_goal, s.lead_source, s.phone, s.message_recipient, s.portal_access`;

async function readStudents(tx: Tx, keptId: string, mergedId: string): Promise<{ kept: StudentRow; merged: StudentRow } | null> {
  const rows = (await tx.execute(sql`select ${STUDENT_COLUMNS} from student s where s.id in (${keptId}::uuid, ${mergedId}::uuid)`)) as unknown as StudentRow[];
  const kept = rows.find((r) => r.id === keptId);
  const merged = rows.find((r) => r.id === mergedId);
  return kept && merged ? { kept, merged } : null;
}

/**
 * The student's own fields as one line, "label: value; label: value", in the fields' order; null when nothing is filled.
 * Never the raw keys and never a removed field (#172): through studentFieldValues, which reads the fields in use.
 */
export async function customFieldsText(tx: Tx, studentId: string): Promise<string | null> {
  const parts = (await studentFieldValues(tx, studentId)).filter((v) => v.value !== null && v.value !== "").map((v) => `${v.label}: ${v.value}`);
  return parts.length > 0 ? parts.join("; ") : null;
}

/** The display value of a student field (dates as ISO, enums as keys, booleans as "true"/"false"). */
function studentValue(r: StudentRow, field: StudentMergeField, customText: string | null): string | null {
  switch (field) {
    case "portal_access":
      return r.portal_access ? "true" : "false";
    case "custom_fields":
      return customText;
    default:
      return (r[field] as string | null) ?? null;
  }
}

const countsOf = async (tx: Tx, studentId: string): Promise<MergeCounts> => {
  const [r] = (await tx.execute(sql`select
      (select count(*) from enrolment x where x.student_id = ${studentId}::uuid)::int as enrolments,
      (select count(*) from class_enrolment x where x.student_id = ${studentId}::uuid)::int as class_places,
      (select count(*) from attendance x where x.student_id = ${studentId}::uuid)::int as attendance,
      (select count(*) from message x where x.student_id = ${studentId}::uuid)::int as messages,
      (select count(*) from student_guardian x where x.student_id = ${studentId}::uuid)::int as parents,
      (select count(*) from consent_record x where x.student_id = ${studentId}::uuid)::int as consents`)) as unknown as {
    enrolments: number;
    class_places: number;
    attendance: number;
    messages: number;
    parents: number;
    consents: number;
  }[];
  return { enrolments: r.enrolments, classPlaces: r.class_places, attendance: r.attendance, messages: r.messages, parents: r.parents, consents: r.consents };
};

/**
 * AC1: the side-by-side view of two student records: every field with both values, the counts of what
 * moves (no money), and the conflicts of `app_student_merge_conflicts()`. One `student.viewed` entry per
 * record shown, as the profile writes. `keptId` is the record the user opened, `mergedId` the duplicate.
 */
export async function previewStudentMerge(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<StudentMergePreview>> {
  const { tx } = deps;
  // The role first, before anything is parsed or looked up (AC4).
  authorize(ctx, "write", "record_merge", null, { entity: { type: "student" } });
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { keptId, mergedId } = parsed.data;
  const rows = await readStudents(tx, keptId, mergedId);
  // Outside the user's branches, another center's or missing: the same 403.
  if (!rows) throw forbid(ctx, "write", null, "student", keptId);
  for (const r of [rows.kept, rows.merged]) authorize(ctx, "write", "record_merge", r.branch_id, { entity: { type: "student", id: r.id } });
  const conflicts = toConflicts((await tx.execute(sql`select code, severity, ref_id::text from app_student_merge_conflicts(${keptId}::uuid, ${mergedId}::uuid)`)) as unknown as ConflictRow[]);
  const customText = { kept: await customFieldsText(tx, rows.kept.id), merged: await customFieldsText(tx, rows.merged.id) };
  const fields: MergeFieldRow<StudentMergeField>[] = STUDENT_MERGE_FIELDS.map((field) => {
    const kept = studentValue(rows.kept, field, customText.kept);
    const merged = studentValue(rows.merged, field, customText.merged);
    return { field, kept, merged, same: kept === merged };
  });
  const side = (r: StudentRow) => ({ id: r.id, version: r.version, studentCode: r.student_code, fullName: r.full_name, status: r.status, branchId: r.branch_id });
  for (const r of [rows.kept, rows.merged]) {
    await writeAudit(tx, { action: "student.viewed", entityType: "student", entityId: r.id, branchId: r.branch_id, metadata: { tuitionShown: false }, request: deps.request });
  }
  return ok({
    kept: side(rows.kept),
    merged: side(rows.merged),
    fields,
    counts: { kept: await countsOf(tx, keptId), merged: await countsOf(tx, mergedId) },
    conflicts,
    canConfirm: canConfirm(conflicts),
  });
}

/**
 * AC2: merges `mergedId` into `keptId` in one call of `app_merge_students()` (versions checked, choices per
 * field, missing = keep), then audits `student.merged` in the same transaction.
 */
export async function mergeStudents(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<StudentMergeResult>> {
  const { tx } = deps;
  authorize(ctx, "write", "record_merge", null, { entity: { type: "student" } });
  const parsed = mergeStudentsSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { keptId, mergedId, keptVersion, mergedVersion, choices } = parsed.data;
  const rows = await readStudents(tx, keptId, mergedId);
  if (!rows) throw forbid(ctx, "write", null, "student", keptId);
  for (const r of [rows.kept, rows.merged]) authorize(ctx, "write", "record_merge", r.branch_id, { entity: { type: "student", id: r.id } });
  try {
    return await tx.transaction(async (sp) => {
      const [m] = (await sp.execute(
        sql`select merge_id::text, fields_from_merged, moved from app_merge_students(${keptId}::uuid, ${mergedId}::uuid, ${keptVersion}::int, ${mergedVersion}::int, ${JSON.stringify(choices)}::jsonb)`,
      )) as unknown as { merge_id: string; fields_from_merged: StudentMergeField[]; moved: Record<string, number> }[];
      await writeAudit(sp, {
        action: "student.merged",
        entityType: "student",
        entityId: keptId,
        branchId: rows.kept.branch_id,
        metadata: { mergeId: m.merge_id, mergedStudentId: mergedId, fieldsFromMerged: m.fields_from_merged },
        request: deps.request,
      });
      return ok({ mergeId: m.merge_id, keptId, fieldsFromMerged: m.fields_from_merged, moved: m.moved });
    });
  } catch (err) {
    const mapped = mapMergeError(err, () => forbid(ctx, "write", rows.kept.branch_id, "student", keptId));
    if (mapped) return mapped;
    throw err;
  }
}

type GuardianRow = { id: string; version: number; full_name: string; phone: string | null; email: string | null; merged_into_id: string | null };

async function readGuardians(tx: Tx, keptId: string, mergedId: string): Promise<{ kept: GuardianRow; merged: GuardianRow } | null> {
  const rows = (await tx.execute(
    sql`select g.id::text, g.version::int, g.full_name, g.phone, g.email, g.merged_into_id::text from guardian g where g.id in (${keptId}::uuid, ${mergedId}::uuid)`,
  )) as unknown as GuardianRow[];
  const kept = rows.find((r) => r.id === keptId);
  const merged = rows.find((r) => r.id === mergedId);
  return kept && merged ? { kept, merged } : null;
}

const childrenOf = async (tx: Tx, guardianId: string) =>
  ((await tx.execute(sql`select s.id::text as student_id, s.full_name as name
      from student_guardian sg join student s on s.tenant_id = sg.tenant_id and s.id = sg.student_id
     where sg.guardian_id = ${guardianId}::uuid order by lower(s.full_name), s.id`)) as unknown as { student_id: string; name: string }[]).map((c) => ({
    studentId: c.student_id,
    name: c.name,
  }));

/**
 * AC3: the side-by-side view of two parent records: name, phone and email, the children of each, and the
 * conflicts of `app_guardian_merge_conflicts()` (a different phone is a `choose` conflict shown before
 * confirming; the phone has no preselected choice).
 */
export async function previewGuardianMerge(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<GuardianMergePreview>> {
  const { tx } = deps;
  authorize(ctx, "write", "record_merge", null, { entity: { type: "guardian" } });
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { keptId, mergedId } = parsed.data;
  const rows = await readGuardians(tx, keptId, mergedId);
  if (!rows) throw forbid(ctx, "write", null, "guardian", keptId);
  const [kept, merged] = [rows.kept, rows.merged];
  const conflicts = toConflicts((await tx.execute(sql`select code, severity, ref_id::text from app_guardian_merge_conflicts(${keptId}::uuid, ${mergedId}::uuid)`)) as unknown as ConflictRow[]);
  const row = (field: GuardianMergeField): MergeFieldRow<GuardianMergeField> => {
    const k = kept[field];
    const m = merged[field];
    return { field, kept: k, merged: m, same: k === m };
  };
  return ok({
    kept: { id: kept.id, version: kept.version, fullName: kept.full_name },
    merged: { id: merged.id, version: merged.version, fullName: merged.full_name },
    fields: GUARDIAN_MERGE_FIELDS.map(row),
    children: { kept: await childrenOf(tx, keptId), merged: await childrenOf(tx, mergedId) },
    conflicts,
    canConfirm: canConfirm(conflicts),
  });
}

/** AC3: merges `mergedId` into `keptId` with `app_merge_parents()`; the phone must be chosen when the phones differ. */
export async function mergeGuardians(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<GuardianMergeResult>> {
  const { tx } = deps;
  authorize(ctx, "write", "record_merge", null, { entity: { type: "guardian" } });
  const parsed = mergeGuardiansSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { keptId, mergedId, keptVersion, mergedVersion, choices } = parsed.data;
  const rows = await readGuardians(tx, keptId, mergedId);
  if (!rows) throw forbid(ctx, "write", null, "guardian", keptId);
  try {
    return await tx.transaction(async (sp) => {
      const [m] = (await sp.execute(
        sql`select merge_id::text, fields_from_merged, moved from app_merge_parents(${keptId}::uuid, ${mergedId}::uuid, ${keptVersion}::int, ${mergedVersion}::int, ${JSON.stringify(choices)}::jsonb)`,
      )) as unknown as { merge_id: string; fields_from_merged: GuardianMergeField[]; moved: Record<string, number> }[];
      await writeAudit(sp, {
        action: "guardian.merged",
        entityType: "guardian",
        entityId: keptId,
        branchId: null,
        metadata: { mergeId: m.merge_id, mergedGuardianId: mergedId, fieldsFromMerged: m.fields_from_merged },
        request: deps.request,
      });
      return ok({ mergeId: m.merge_id, keptId, fieldsFromMerged: m.fields_from_merged, moved: m.moved });
    });
  } catch (err) {
    const mapped = mapMergeError(err, () => forbid(ctx, "write", null, "guardian", keptId));
    if (mapped) return mapped;
    throw err;
  }
}

/**
 * The candidate picker for a student: the students of the same branch by name, code or parent phone (the
 * list search; merged students and the record itself left out).
 */
export async function searchStudentCandidates(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<StudentCandidate[]>> {
  const { tx } = deps;
  authorize(ctx, "write", "record_merge", null, { entity: { type: "student" } });
  const parsed = candidatesSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { id, q } = parsed.data;
  const [s] = (await tx.execute(sql`select s.branch_id::text from student s where s.id = ${id}::uuid`)) as unknown as { branch_id: string }[];
  if (!s) throw forbid(ctx, "write", null, "student", id);
  authorize(ctx, "write", "record_merge", s.branch_id, { entity: { type: "student", id } });
  if (q === "") return ok([]);
  const page = await listStudents(tx, { branchIds: [s.branch_id], q, status: null, courseId: null, cursor: null });
  return ok(
    page.items
      .filter((i) => i.id !== id && i.status !== "merged")
      .slice(0, 20)
      .map((i) => ({ id: i.id, fullName: i.fullName, studentCode: i.studentCode, dateOfBirth: i.dateOfBirth, parentPhone: i.parentPhone })),
  );
}

/**
 * The candidate picker for a parent: the other parents of the same children, plus the parent with the
 * phone typed (`app_find_guardian_by_phone`, which skips merged parents).
 */
export async function searchGuardianCandidates(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<GuardianCandidate[]>> {
  const { tx } = deps;
  authorize(ctx, "write", "record_merge", null, { entity: { type: "guardian" } });
  const parsed = candidatesSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { id, q } = parsed.data;
  const [g] = (await tx.execute(sql`select g.id::text from guardian g where g.id = ${id}::uuid and g.merged_into_id is null`)) as unknown as { id: string }[];
  if (!g) throw forbid(ctx, "write", null, "guardian", id);
  const siblings = (await tx.execute(sql`select distinct g2.id::text, g2.full_name, g2.phone
      from student_guardian a
      join student_guardian b on b.tenant_id = a.tenant_id and b.student_id = a.student_id and b.guardian_id <> a.guardian_id
      join guardian g2 on g2.tenant_id = b.tenant_id and g2.id = b.guardian_id
     where a.guardian_id = ${id}::uuid and g2.merged_into_id is null
     order by g2.full_name, g2.id::text
     limit 20`)) as unknown as { id: string; full_name: string; phone: string }[];
  const out = new Map<string, GuardianCandidate>(siblings.map((r) => [r.id, { id: r.id, fullName: r.full_name, phone: r.phone, sharedChild: true }]));
  const phone = q === "" ? null : normalizeVnPhone(q);
  if (q !== "" && !phone) return fail("validation.invalid", { fields: { q: "students.invalid_phone" } });
  if (phone) {
    const [found] = (await tx.execute(sql`select id::text, full_name from app_find_guardian_by_phone(${phone})`)) as unknown as { id: string; full_name: string }[];
    if (found && found.id !== id && !out.has(found.id)) out.set(found.id, { id: found.id, fullName: found.full_name, phone, sharedChild: false });
  }
  out.delete(id);
  return ok([...out.values()]);
}

/** The kept record's "Merged from <code>, <date>" rows (record_merge by kept id). */
export async function listMergesInto(deps: MergeDeps, ctx: PermissionContext, raw: unknown): Promise<Result<MergeHistoryItem[]>> {
  const { tx } = deps;
  authorize(ctx, "read", "record_merge", null, { entity: { type: "student" } });
  const parsed = listMergesSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { kind, id } = parsed.data;
  const rows = (await tx.execute(sql`select r.id::text as merge_id,
        coalesce(r.merged_student_id, r.merged_guardian_id)::text as merged_id,
        ms.student_code as merged_code,
        to_char(r.merged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as merged_at,
        r.merged_by::text as by_id, u.full_name as by_name
      from record_merge r
      left join student ms on ms.tenant_id = r.tenant_id and ms.id = r.merged_student_id
      left join app_user u on u.tenant_id = r.tenant_id and u.id = r.merged_by
     where r.kind = ${kind} and ${kind === "student" ? sql`r.kept_student_id` : sql`r.kept_guardian_id`} = ${id}::uuid
     order by r.merged_at desc, r.id desc`)) as unknown as { merge_id: string; merged_id: string; merged_code: string | null; merged_at: string; by_id: string; by_name: string | null }[];
  return ok(rows.map((r) => ({ mergeId: r.merge_id, mergedId: r.merged_id, mergedCode: r.merged_code, mergedAt: r.merged_at, mergedBy: { id: r.by_id, name: r.by_name ?? "" } })));
}
