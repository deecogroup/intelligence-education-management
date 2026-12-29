// Student form, parents and consent (issue #33). Rules:
// - Owner, branch managers and sales add and change students in their branches; the accountant
//   reads only (permission map `students.write`; the database checks it again with
//   app_can_write_student_records(), migration 0018). HR and teachers: 403.
// - A student outside the user's branches or tenant is `not_found` (RLS hides it; 0007).
// - A parent phone that already belongs to a parent of the center links that parent (siblings,
//   defaults row 38); otherwise a new parent is created. A new student whose name matches a
//   student linked to that phone is a likely duplicate (defaults row 16): staff are warned and
//   must confirm before saving.
// - The last parent of a minor cannot be removed (AC4). Consent is append-only history (AC5);
//   only a parent consents for a minor (defaults row 27).
// - Every change is audited with field names and masked phones, never names or dates (AC6 and
//   the audit rules of issue #12).
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { appUser, consentRecord, guardian, student, studentGuardian, type Tx } from "@/db";
import type { ConsentScope, CustomFieldValue, CustomFieldValues, GuardianRelationship } from "@/db/schema";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { GuardianAuditField, StudentAuditField } from "@/lib/audit/actions";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { maskPhone } from "@/lib/phone";
import { tenantToday } from "@/lib/tenancy/today";
import { compareNames, normalizeName } from "@/features/import/check";
import { customFieldsPatch, studentFieldWriteError, studentFormFields } from "@/features/student-fields/service";
import { parseStudentFieldValues, type StudentFieldPatch } from "@/features/student-fields/values";
import type { StudentFormField } from "@/features/student-fields/types";
import {
  addGuardianSchema,
  consentInstant,
  createStudentSchema,
  fieldErrors,
  guardianLinkSchema,
  isMinor,
  recordConsentSchema,
  updateGuardianLinkSchema,
  updateGuardianSchema,
  updateStudentSchema,
} from "./schemas";

export type StudentDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const invalid = (fields: Record<string, string>) =>
  fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

/** Runs `fn`; a clash on the one-primary-contact index (a concurrent change) is `conflict.stale`. */
async function primaryClashIsStale<R>(fn: () => Promise<Result<R>>): Promise<Result<R>> {
  try {
    return await fn();
  } catch (e) {
    if (isUnique(e, "student_guardian_tenant_student_primary_key")) return fail("conflict.stale");
    throw e;
  }
}

// A unique violation aborts the transaction: callers return straight away (the request's
// transaction then rolls back), never run more statements after catching one.
export const isUnique = (e: unknown, constraint: string) => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = err.cause ?? err;
  return c.code === "23505" && c.constraint_name === constraint;
};

/** Students linked to a parent phone anywhere in the center (app_import_match_students, 0011). */
export type PhoneMatch = {
  guardianId: string;
  studentId: string | null;
  studentBranchId: string | null;
  studentFullName: string | null;
  studentCode: string | null;
};

export async function matchPhone(tx: Tx, phone: string): Promise<PhoneMatch[]> {
  // Its own statement: the function widens the branch list for its one query (0011).
  const rows = (await tx.execute(sql`select * from app_import_match_students(array[${phone}]::text[])`)) as unknown as {
    guardian_id: string;
    student_id: string | null;
    student_branch_id: string | null;
    student_full_name: string | null;
    student_code: string | null;
  }[];
  return rows.map((r) => ({
    guardianId: r.guardian_id,
    studentId: r.student_id,
    studentBranchId: r.student_branch_id,
    studentFullName: r.student_full_name,
    studentCode: r.student_code,
  }));
}

export type PhoneLookup = {
  /** The center's parent with this phone, or null for a new parent. */
  guardian: { id: string; fullName: string } | null;
  /**
   * Their children. Students of the user's branches with name and code; students of other
   * branches with code and branch only (no name), so a lookup does not reveal other branches'
   * minors (defaults row 38).
   */
  children: { id: string | null; fullName: string | null; studentCode: string; branchId: string }[];
};

/**
 * AC2: what a typed parent phone matches. Callers: the add form and the add-parent panel
 * (owner, branch manager, sales). Exact match on the normalised number only.
 */
export async function lookupParentPhone(deps: StudentDeps, ctx: PermissionContext, phone: string): Promise<PhoneLookup> {
  authorize(ctx, "write", "students", null, { entity: { type: "tenant" } });
  const [g] = (await deps.tx.execute(sql`select id, full_name from app_find_guardian_by_phone(${phone})`)) as unknown as {
    id: string;
    full_name: string;
  }[];
  if (!g) {
    await auditLookup(deps, { matched: false, matchCount: 0, hiddenCount: 0 });
    return { guardian: null, children: [] };
  }
  const own = new Set(ctx.branchIds);
  const children = (await matchPhone(deps.tx, phone))
    .filter((m) => m.studentId && m.studentCode && m.studentBranchId)
    .map((m) => {
      const visible = own.has(m.studentBranchId!);
      return {
        id: visible ? m.studentId : null,
        fullName: visible ? m.studentFullName : null,
        studentCode: m.studentCode!,
        branchId: m.studentBranchId!,
      };
    });
  await auditLookup(deps, {
    matched: true,
    matchCount: children.length,
    hiddenCount: children.filter((c) => c.id === null).length,
  });
  return { guardian: { id: g.id, fullName: g.full_name }, children };
}

/** One entry per lookup (ADR 0007 step 5): counts only, never the phone. */
function auditLookup(deps: StudentDeps, metadata: { matched: boolean; matchCount: number; hiddenCount: number }) {
  return writeAudit(deps.tx, { action: "student.parent_looked_up", entityType: "tenant", metadata, request: deps.request });
}

/** AC1–AC3: adds a student with one parent (new or existing). */
export async function createStudent(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = createStudentSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  authorize(ctx, "write", "students", input.branchId, { entity: { type: "branch", id: input.branchId } });
  const { tx } = deps;
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (input.dateOfBirth && input.dateOfBirth > today) return invalid({ dateOfBirth: "students.date_in_future" });
  // The center's own fields (#172): every required one filled; nothing is saved on an error.
  let custom: { fields: StudentFormField[]; set: Record<string, CustomFieldValue> } | null = null;
  if (input.customFields !== undefined) {
    const fields = await studentFormFields(tx);
    const parsedValues = parseStudentFieldValues(fields, input.customFields, { requireAll: true });
    if (!parsedValues.ok) return customFieldsError(parsedValues.errors);
    custom = { fields, set: parsedValues.set };
  }

  // Defaults row 16: same name (accent- and case-insensitive) + same parent phone = likely
  // duplicate, at any branch. Staff see it (with a link when the student is theirs) and confirm.
  const matches = await matchPhone(tx, input.guardian.phone);
  const name = normalizeName(input.fullName);
  const duplicate = matches.find((m) => m.studentFullName && compareNames(name, normalizeName(m.studentFullName)) === "same");
  if (duplicate && !input.overrideDuplicate) {
    const visible = duplicate.studentBranchId !== null && ctx.branchIds.includes(duplicate.studentBranchId);
    return fail("students.likely_duplicate", {
      meta: {
        studentCode: duplicate.studentCode ?? "",
        branchId: duplicate.studentBranchId ?? "",
        ...(visible && duplicate.studentId ? { studentId: duplicate.studentId } : {}),
      },
    });
  }

  try {
    const values = { ...input, ...(custom && Object.keys(custom.set).length > 0 ? { customFields: custom.set } : {}) };
    const link = { duplicateLevel: duplicate ? ("same" as const) : null, existingGuardianId: matches[0]?.guardianId ?? null };
    // With the center's own fields the write is in a savepoint: a value the database refuses answers a result and the request still commits.
    return custom ? await tx.transaction((sp) => insertStudentWithParent({ ...deps, tx: sp }, ctx, values, link)) : await insertStudentWithParent(deps, ctx, values, link);
  } catch (e) {
    // The database refused a value (a field removed or an option archived since the fields were read): reload.
    const mapped = custom ? studentFieldWriteError(e, new Map(custom.fields.map((f) => [f.key, f.id]))) : null;
    if (mapped) return mapped;
    throw e;
  }
}

/** Field errors of the center's own fields: a field removed since the form opened is `conflict.stale`. */
function customFieldsError(errors: Record<string, ErrorCode>): Result<never> {
  return Object.values(errors).includes("conflict.stale") ? fail("conflict.stale") : invalid(errors);
}

/** The student and parent fields both entry points (student form, lead form) save. */
export type NewStudentWithParent = {
  branchId: string;
  fullName: string;
  dateOfBirth?: string | null;
  school?: string | null;
  grade?: string | null;
  level?: string | null;
  learningGoal?: string | null;
  leadSource?: string | null;
  messageRecipient?: "parent" | "student" | "both";
  phone?: string | null;
  /** The center's own fields, by key, already checked against the fields in use (#172). */
  customFields?: Record<string, CustomFieldValue>;
  guardian: { fullName: string; phone: string; relationship: GuardianRelationship };
};

/**
 * Inserts a student (status `lead`, the table default) with one primary parent: an existing
 * parent of the center when `existingGuardianId` is given (siblings, defaults row 38), else a new
 * one. Writes `student.created` and `student.guardian_linked`. The caller has authorized the
 * branch and run the duplicate check; `duplicateLevel` says what it found and the user
 * overrode (null: nothing). A concurrent save of the same phone or code is `conflict.stale`: the
 * error aborts the transaction, so the caller returns straight away.
 */
export async function insertStudentWithParent(
  deps: StudentDeps,
  ctx: PermissionContext,
  input: NewStudentWithParent,
  opts: { duplicateLevel: "same" | "similar" | null; existingGuardianId: string | null },
): Promise<Result<{ id: string }>> {
  const { tx } = deps;
  const existingGuardianId = opts.existingGuardianId;
  const [code] = (await tx.execute(sql`select app_next_student_codes(1) as codes`)) as unknown as { codes: string[] }[];
  try {
    let guardianId = existingGuardianId;
    if (!guardianId) {
      const [g] = await tx
        .insert(guardian)
        .values({ tenantId: ctx.tenantId, fullName: input.guardian.fullName, phone: input.guardian.phone })
        .returning({ id: guardian.id });
      guardianId = g.id;
    }
    const [s] = await tx
      .insert(student)
      .values({
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        studentCode: code.codes[0],
        fullName: input.fullName,
        dateOfBirth: input.dateOfBirth ?? null,
        school: input.school ?? null,
        grade: input.grade ?? null,
        level: input.level ?? null,
        learningGoal: input.learningGoal ?? null,
        leadSource: input.leadSource ?? null,
        ...(input.messageRecipient ? { messageRecipient: input.messageRecipient } : {}),
        phone: input.phone ?? null,
        ...(input.customFields ? { customFields: input.customFields as CustomFieldValues } : {}),
      })
      .returning({ id: student.id });
    await tx.insert(studentGuardian).values({
      tenantId: ctx.tenantId,
      studentId: s.id,
      guardianId,
      relationship: input.guardian.relationship,
      isPrimary: true,
    });
    await writeAudit(tx, {
      action: "student.created",
      entityType: "student",
      entityId: s.id,
      branchId: input.branchId,
      metadata: { familyReused: existingGuardianId !== null, duplicateOverridden: opts.duplicateLevel !== null },
      request: deps.request,
    });
    await writeAudit(tx, {
      action: "student.guardian_linked",
      entityType: "student",
      entityId: s.id,
      branchId: input.branchId,
      metadata: { guardianId, relationship: input.guardian.relationship, primary: true, existing: existingGuardianId !== null },
      request: deps.request,
    });
    return ok({ id: s.id });
  } catch (e) {
    // Another request saved the same parent phone (or code) a moment ago: rolled back, retry.
    if (isUnique(e, "guardian_tenant_phone_key") || isUnique(e, "student_tenant_code_key")) return fail("conflict.stale");
    throw e;
  }
}

/**
 * Serialises changes to one student's parent links (last-parent rule, the one primary contact):
 * every link mutation locks the student row first, so concurrent requests run one after the
 * other and each sees the other's result.
 */
async function lockLinks(tx: Tx, studentId: string) {
  await tx.execute(sql`select 1 from student where id = ${studentId} for no key update`);
}

/** The student row as stored, re-read under RLS (0007 step 3); null = not found for this user. */
async function readStudent(tx: Tx, id: string) {
  const [row] = await tx.select().from(student).where(eq(student.id, id));
  return row ?? null;
}

/** Re-reads the student and checks the branch: not_found when hidden, ForbiddenError when read-only. */
async function studentForWrite(tx: Tx, ctx: PermissionContext, id: string) {
  const row = await readStudent(tx, id);
  if (!row) return null;
  authorize(ctx, "write", "students", row.branchId, { entity: { type: "student", id } });
  return row;
}

const STUDENT_FIELDS = [
  "fullName",
  "dateOfBirth",
  "school",
  "grade",
  "level",
  "learningGoal",
  "leadSource",
  "phone",
  "messageRecipient",
  "status",
] as const satisfies readonly StudentAuditField[];

/** AC1, AC6: corrects a student's details (optimistic: `version` must match). */
export async function updateStudent(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = updateStudentSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const current = await studentForWrite(tx, ctx, input.id);
  if (!current) return fail("not_found");
  if (current.version !== input.version) return fail("conflict.stale");
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (input.dateOfBirth && input.dateOfBirth > today) return invalid({ dateOfBirth: "students.date_in_future" });

  const next = {
    fullName: input.fullName,
    dateOfBirth: input.dateOfBirth,
    school: input.school,
    grade: input.grade,
    level: input.level,
    learningGoal: input.learningGoal,
    leadSource: input.leadSource,
    phone: input.phone,
    messageRecipient: input.messageRecipient,
    status: input.status,
  };
  const changed: StudentAuditField[] = STUDENT_FIELDS.filter((f) => (current[f] ?? null) !== (next[f] ?? null));
  // The center's own fields (#172): a patch of the keys that really change; the rest of the object is not touched.
  let custom: { fields: StudentFormField[]; patch: StudentFieldPatch; ids: string[] } | null = null;
  if (input.customFields !== undefined) {
    const fields = await studentFormFields(tx);
    const stored = (current.customFields ?? {}) as CustomFieldValues;
    // A list value the student already has stays as it is, even when its option was archived since.
    const sent = Object.fromEntries(
      Object.entries(input.customFields).filter(([id, v]) => {
        const f = fields.find((x) => x.id === id);
        return !(f?.type === "list" && v !== "" && stored[f.key] === v);
      }),
    );
    const parsedValues = parseStudentFieldValues(fields, sent, { requireAll: false });
    if (!parsedValues.ok) return customFieldsError(parsedValues.errors);
    const set = Object.fromEntries(Object.entries(parsedValues.set).filter(([k, v]) => stored[k] !== v));
    const remove = parsedValues.remove.filter((k) => k in stored);
    const ids = fields.filter((f) => f.key in set || remove.includes(f.key)).map((f) => f.id);
    if (ids.length > 0) {
      custom = { fields, patch: { set, remove }, ids };
      changed.push("customFields");
    }
  }
  if (changed.length === 0) return ok({ id: current.id });
  // Leaving reason belongs to the leaving flow (out of scope); a student coming back loses it.
  const leaving = input.status === "left" ? {} : { leavingReason: null, leavingNote: null };
  let updated: { id: string }[];
  try {
    const write = (t: Tx) =>
      t
        .update(student)
        .set({
          ...next,
          ...leaving,
          // (custom_fields - remove) || set, in the same statement and under the same version check.
          ...(custom ? { customFields: customFieldsPatch(custom.patch) } : {}),
          version: sql`${student.version} + 1`,
        })
        .where(and(eq(student.id, current.id), eq(student.version, input.version)))
        .returning({ id: student.id });
    // With the center's own fields the write is in a savepoint: a value the database refuses answers a result and the request still commits.
    updated = custom ? await tx.transaction((sp) => write(sp)) : await write(tx);
  } catch (e) {
    const mapped = custom ? studentFieldWriteError(e, new Map(custom.fields.map((f) => [f.key, f.id]))) : null;
    if (mapped) return mapped;
    throw e;
  }
  if (updated.length === 0) return fail("conflict.stale");
  const phoneChanged = changed.includes("phone");
  await writeAudit(tx, {
    action: "student.updated",
    entityType: "student",
    entityId: current.id,
    branchId: current.branchId,
    metadata: {
      fields: changed,
      previousMasked: phoneChanged && current.phone ? maskPhone(current.phone) : null,
      currentMasked: phoneChanged && next.phone ? maskPhone(next.phone) : null,
      // Codes, not personal data, so their old and new values are kept (AC6).
      ...(changed.includes("status") ? { statusFrom: current.status, statusTo: next.status } : {}),
      ...(changed.includes("messageRecipient") ? { recipientFrom: current.messageRecipient, recipientTo: next.messageRecipient } : {}),
      // Which of the center's own fields changed: ids only, never a label or a value (#172).
      ...(custom ? { customFieldIds: custom.ids } : {}),
    },
    request: deps.request,
  });
  return ok({ id: current.id });
}


async function linksOf(tx: Tx, studentId: string) {
  return tx
    .select({ guardianId: studentGuardian.guardianId, relationship: studentGuardian.relationship, isPrimary: studentGuardian.isPrimary })
    .from(studentGuardian)
    .where(eq(studentGuardian.studentId, studentId))
    .orderBy(desc(studentGuardian.isPrimary), asc(studentGuardian.createdAt), asc(studentGuardian.guardianId));
}

async function clearPrimary(tx: Tx, studentId: string) {
  await tx
    .update(studentGuardian)
    .set({ isPrimary: false })
    .where(and(eq(studentGuardian.studentId, studentId), eq(studentGuardian.isPrimary, true)));
}

/** AC2, AC4: links a parent (existing by phone, or new) to a student. */
export function addGuardian(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ guardianId: string }>> {
  return primaryClashIsStale(() => addGuardianBody(deps, ctx, raw));
}

async function addGuardianBody(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ guardianId: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = addGuardianSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const s = await studentForWrite(tx, ctx, input.studentId);
  if (!s) return fail("not_found");
  await lockLinks(tx, s.id);
  const [found] = (await tx.execute(sql`select id from app_find_guardian_by_phone(${input.phone})`)) as unknown as { id: string }[];
  const links = await linksOf(tx, s.id);
  if (found && links.some((l) => l.guardianId === found.id)) return invalid({ phone: "students.guardian_already_linked" });
  let guardianId = found?.id ?? null;
  try {
    if (!guardianId) {
      const [g] = await tx
        .insert(guardian)
        .values({ tenantId: ctx.tenantId, fullName: input.fullName, phone: input.phone })
        .returning({ id: guardian.id });
      guardianId = g.id;
    }
  } catch (e) {
    if (isUnique(e, "guardian_tenant_phone_key")) return fail("conflict.stale");
    throw e;
  }
  const primary = input.primary || links.length === 0;
  if (primary) await clearPrimary(tx, s.id);
  await tx.insert(studentGuardian).values({
    tenantId: ctx.tenantId,
    studentId: s.id,
    guardianId,
    relationship: input.relationship,
    isPrimary: primary,
  });
  await writeAudit(tx, {
    action: "student.guardian_linked",
    entityType: "student",
    entityId: s.id,
    branchId: s.branchId,
    metadata: { guardianId, relationship: input.relationship, primary, existing: Boolean(found) },
    request: deps.request,
  });
  return ok({ guardianId });
}

/** AC4: unlinks a parent; the last parent of a minor stays until another is added. */
export async function removeGuardian(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = guardianLinkSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const s = await studentForWrite(tx, ctx, input.studentId);
  if (!s) return fail("not_found");
  // Two removals cannot each leave the other as "not the last".
  await lockLinks(tx, s.id);
  const links = await linksOf(tx, s.id);
  const link = links.find((l) => l.guardianId === input.guardianId);
  if (!link) return fail("students.guardian_not_linked");
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (links.length === 1 && isMinor(s.dateOfBirth, today)) return fail("students.last_guardian");
  await tx.delete(studentGuardian).where(and(eq(studentGuardian.studentId, s.id), eq(studentGuardian.guardianId, link.guardianId)));
  await writeAudit(tx, {
    action: "student.guardian_unlinked",
    entityType: "student",
    entityId: s.id,
    branchId: s.branchId,
    metadata: { guardianId: link.guardianId },
    request: deps.request,
  });
  // The primary contact left: the next parent becomes primary, so messages still have a recipient.
  const next = links.find((l) => l.guardianId !== link.guardianId);
  if (link.isPrimary && next) {
    await tx
      .update(studentGuardian)
      .set({ isPrimary: true })
      .where(and(eq(studentGuardian.studentId, s.id), eq(studentGuardian.guardianId, next.guardianId)));
    await writeAudit(tx, {
      action: "student.guardian_changed",
      entityType: "student",
      entityId: s.id,
      branchId: s.branchId,
      metadata: { guardianId: next.guardianId, fields: ["primary"] },
      request: deps.request,
    });
  }
  return ok({ id: s.id });
}

/** AC4: changes a link's relationship and primary contact. */
export function updateGuardianLink(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  return primaryClashIsStale(() => updateGuardianLinkBody(deps, ctx, raw));
}

async function updateGuardianLinkBody(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = updateGuardianLinkSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const s = await studentForWrite(tx, ctx, input.studentId);
  if (!s) return fail("not_found");
  await lockLinks(tx, s.id);
  const links = await linksOf(tx, s.id);
  const link = links.find((l) => l.guardianId === input.guardianId);
  if (!link) return fail("students.guardian_not_linked");
  const fields: ("relationship" | "primary")[] = [];
  if (link.relationship !== input.relationship) fields.push("relationship");
  // Unsetting the only primary contact is not a change: one parent stays primary.
  const primary = input.primary || (link.isPrimary && links.length === 1);
  if (link.isPrimary !== primary) fields.push("primary");
  if (fields.length === 0) return ok({ id: s.id });
  if (primary && !link.isPrimary) await clearPrimary(tx, s.id);
  await tx
    .update(studentGuardian)
    .set({ relationship: input.relationship as GuardianRelationship, isPrimary: primary })
    .where(and(eq(studentGuardian.studentId, s.id), eq(studentGuardian.guardianId, link.guardianId)));
  await writeAudit(tx, {
    action: "student.guardian_changed",
    entityType: "student",
    entityId: s.id,
    branchId: s.branchId,
    metadata: { guardianId: link.guardianId, fields },
    request: deps.request,
  });
  // Turning the primary flag off makes another parent primary.
  if (link.isPrimary && !primary) {
    const next = links.find((l) => l.guardianId !== link.guardianId)!;
    await tx
      .update(studentGuardian)
      .set({ isPrimary: true })
      .where(and(eq(studentGuardian.studentId, s.id), eq(studentGuardian.guardianId, next.guardianId)));
    await writeAudit(tx, {
      action: "student.guardian_changed",
      entityType: "student",
      entityId: s.id,
      branchId: s.branchId,
      metadata: { guardianId: next.guardianId, fields: ["primary"] },
      request: deps.request,
    });
  }
  return ok({ id: s.id });
}

const GUARDIAN_FIELDS = ["fullName", "phone", "email"] as const satisfies readonly GuardianAuditField[];

/** AC6: corrects a parent's name, phone or email (they may be linked to siblings too). */
export async function updateGuardian(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = updateGuardianSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const s = await studentForWrite(tx, ctx, input.studentId);
  if (!s) return fail("not_found");
  const links = await linksOf(tx, s.id);
  if (!links.some((l) => l.guardianId === input.guardianId)) return fail("students.guardian_not_linked");
  const [current] = await tx.select().from(guardian).where(eq(guardian.id, input.guardianId));
  // A merged parent (#171: no phone, no children) is not edited; it is never linked, so not reached here.
  if (!current || current.phone === null) return fail("not_found");
  if (current.version !== input.version) return fail("conflict.stale");
  const next = { fullName: input.fullName, phone: input.phone, email: input.email };
  const changed = GUARDIAN_FIELDS.filter((f) => (current[f] ?? null) !== (next[f] ?? null));
  if (changed.length === 0) return ok({ id: current.id });
  // A parent who also has children at a branch outside the user's branches: only the owner
  // changes their details. The phone is the parent's portal sign-in, which reaches those
  // children too (defaults row 83).
  if (ctx.role !== "owner") {
    const elsewhere = (await matchPhone(tx, current.phone)).some(
      (m) => m.studentBranchId !== null && !ctx.branchIds.includes(m.studentBranchId),
    );
    if (elsewhere) return fail("students.guardian_shared_other_branch");
  }
  try {
    // A savepoint, so a phone held by another parent answers a field error.
    const updated = await tx.transaction((sp) =>
      sp
        .update(guardian)
        .set({ ...next, version: sql`${guardian.version} + 1` })
        .where(and(eq(guardian.id, current.id), eq(guardian.version, input.version)))
        .returning({ id: guardian.id }),
    );
    if (updated.length === 0) return fail("conflict.stale");
  } catch (e) {
    if (isUnique(e, "guardian_tenant_phone_key")) return invalid({ phone: "students.guardian_phone_taken" });
    throw e;
  }
  const phoneChanged = changed.includes("phone");
  await writeAudit(tx, {
    action: "guardian.updated",
    entityType: "guardian",
    entityId: current.id,
    branchId: s.branchId,
    metadata: {
      fields: changed,
      previousMasked: phoneChanged ? maskPhone(current.phone) : null,
      currentMasked: phoneChanged ? maskPhone(next.phone) : null,
    },
    request: deps.request,
  });
  return ok({ id: current.id });
}

/** AC5: records consent given or withdrawn for one or more scopes; never overwrites history. */
export async function recordConsent(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = recordConsentSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const s = await studentForWrite(tx, ctx, input.studentId);
  if (!s) return fail("not_found");
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  if (input.date > today) return invalid({ date: "students.date_in_future" });
  if (input.guardianId === null && isMinor(s.dateOfBirth, today)) return invalid({ guardianId: "students.consent_guardian_required" });
  if (input.guardianId !== null) {
    const links = await linksOf(tx, s.id);
    if (!links.some((l) => l.guardianId === input.guardianId)) return invalid({ guardianId: "students.guardian_not_linked" });
  }
  // A withdrawal needs a note (ADR 0010 §5); checked before the insert, the database repeats it.
  if (input.decision === "withdrawn" && !input.note) return invalid({ note: "students.consent_note_required" });
  const occurredAt = consentInstant(input.date, today, timeZone, deps.now?.() ?? new Date());
  const scopes = [...new Set(input.scopes)] as ConsentScope[];
  try {
    // In a savepoint, so a refusal by the database becomes a field error and not an aborted transaction.
    await tx.transaction(async (sp) => {
      await sp.insert(consentRecord).values(
        scopes.map((scope) => ({
          tenantId: ctx.tenantId,
          studentId: s.id,
          guardianId: input.guardianId,
          scope,
          decision: input.decision,
          source: "staff",
          recordedByUserId: ctx.userId,
          occurredAt,
          note: input.note ?? null,
        })),
      );
    });
  } catch (e) {
    const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    if (c.code === "23514" && c.constraint_name === "consent_record_staff_note_required") return invalid({ note: "students.consent_note_required" });
    if (c.code === "23514" && c.constraint_name === "consent_record_note_check") return invalid({ note: "validation.invalid" });
    throw e;
  }
  for (const scope of scopes) {
    await writeAudit(tx, {
      action: input.decision === "withdrawn" ? "consent.withdrawn" : "consent.recorded",
      entityType: "student",
      entityId: s.id,
      branchId: s.branchId,
      // Never the note itself (ADR 0010 §5).
      metadata:
        input.decision === "withdrawn"
          ? { scope, source: "staff", guardianId: input.guardianId, selfDecided: false, explained: true }
          : { scope, decision: input.decision, source: "staff", guardianId: input.guardianId },
      request: deps.request,
    });
  }
  return ok({ id: s.id });
}

export type ConsentHistoryItem = {
  id: string;
  scope: ConsentScope;
  decision: "granted" | "withdrawn";
  source: "staff" | "portal" | "zalo";
  occurredAt: Date;
  guardianName: string | null;
  recordedByName: string | null;
  /** Staff rows only: why staff recorded it (#175). */
  note: string | null;
};

/** AC5: the whole consent history of a student, newest first (read under RLS). */
export async function listConsentHistory(tx: Tx, studentId: string): Promise<ConsentHistoryItem[]> {
  const rows = await tx
    .select({
      id: consentRecord.id,
      scope: consentRecord.scope,
      decision: consentRecord.decision,
      source: consentRecord.source,
      occurredAt: consentRecord.occurredAt,
      guardianName: guardian.fullName,
      recordedByName: appUser.fullName,
      note: consentRecord.note,
    })
    .from(consentRecord)
    .leftJoin(guardian, and(eq(guardian.tenantId, consentRecord.tenantId), eq(guardian.id, consentRecord.guardianId)))
    .leftJoin(appUser, and(eq(appUser.tenantId, consentRecord.tenantId), eq(appUser.id, consentRecord.recordedByUserId)))
    .where(eq(consentRecord.studentId, studentId))
    .orderBy(desc(consentRecord.occurredAt), desc(consentRecord.id));
  return rows.map((r) => ({
    ...r,
    id: String(r.id),
    decision: r.decision as ConsentHistoryItem["decision"],
    source: r.source as ConsentHistoryItem["source"],
  }));
}

export type EditableGuardian = {
  id: string;
  version: number;
  fullName: string;
  phone: string;
  email: string | null;
  relationship: GuardianRelationship;
  isPrimary: boolean;
};

export type StudentForEdit = {
  id: string;
  version: number;
  branchId: string;
  studentCode: string;
  fullName: string;
  dateOfBirth: string | null;
  school: string | null;
  grade: string | null;
  level: string | null;
  learningGoal: string | null;
  leadSource: string | null;
  phone: string | null;
  messageRecipient: "parent" | "student" | "both";
  status: "lead" | "enrolled" | "left";
  /** Whether the student is under 18 today (or has no date of birth): consent only by a parent. */
  minor: boolean;
  guardians: EditableGuardian[];
  consent: ConsentHistoryItem[];
};

/** The edit screen's data, or null when hidden (404). The caller authorizes the branch. */
export async function loadStudentForEdit(deps: StudentDeps, ctx: PermissionContext, id: string): Promise<StudentForEdit | null> {
  const { tx } = deps;
  const s = await readStudent(tx, id);
  // A merged student (#171) is not edited: its profile points at the kept record.
  if (!s || s.status === "merged") return null;
  const guardians = await tx
    .select({
      id: guardian.id,
      version: guardian.version,
      fullName: guardian.fullName,
      // A linked parent always has a phone (NULL only on a merged parent, which has no links; #171).
      phone: sql<string>`${guardian.phone}`,
      email: guardian.email,
      relationship: studentGuardian.relationship,
      isPrimary: studentGuardian.isPrimary,
    })
    .from(studentGuardian)
    .innerJoin(guardian, and(eq(guardian.tenantId, studentGuardian.tenantId), eq(guardian.id, studentGuardian.guardianId)))
    .where(eq(studentGuardian.studentId, id))
    .orderBy(desc(studentGuardian.isPrimary), asc(studentGuardian.createdAt), asc(guardian.id));
  const { today } = await tenantToday(deps, ctx.tenantId);
  return {
    id: s.id,
    version: s.version,
    branchId: s.branchId,
    studentCode: s.studentCode,
    fullName: s.fullName,
    dateOfBirth: s.dateOfBirth,
    school: s.school,
    grade: s.grade,
    level: s.level,
    learningGoal: s.learningGoal,
    leadSource: s.leadSource,
    phone: s.phone,
    messageRecipient: s.messageRecipient,
    status: s.status,
    minor: isMinor(s.dateOfBirth, today),
    guardians,
    consent: await listConsentHistory(tx, id),
  };
}
