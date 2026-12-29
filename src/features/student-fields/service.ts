// The center's own student fields (issue #172, ADR 0025, docs/specs/architecture.md "Migrated: custom student fields").
// Rules:
// - Only the owner adds, changes, orders, removes and restores fields (permission `student_fields.write`; the
//   database policies check the role again). Removing archives: the values stay on the students, hidden everywhere.
// - A field's type never changes. A list option is archived, never dropped; students keep their option.
// - Values live in `student.custom_fields` ({key: value}). The key is made by the database and never leaves the
//   server except inside the import mapping. Saving a student writes a patch ((custom_fields - remove) || set), never
//   the whole object, or the values of removed fields would be lost.
// - Reads drop removed fields. Teachers and HR get only fields marked visible to them, through the two database
//   functions (they have no student row).
// - Audit: types, flags and counts, never a label, an option text or a value.
import { and, asc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { customFieldDefinition, student, type Tx } from "@/db";
import { CUSTOM_FIELD_LIMITS, CUSTOM_FIELD_TYPES, type CustomFieldOption, type CustomFieldValue, type CustomFieldValues } from "@/db/schema";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { StudentFieldAuditField } from "@/lib/audit/actions";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import type { StudentFieldDefinition, StudentFieldValue, StudentFormField } from "./types";
import type { StudentFieldPatch } from "./values";

export { parseStudentFieldValues, parseFieldValue, foldLabel } from "./values";
export type { StudentFieldPatch, ParsedStudentFieldValues } from "./values";

export type StudentFieldDeps = { tx: Tx; request?: AuditRequest };

const entity = (id?: string) => ({ entity: { type: "tenant" as const, id } });
const invalid = (fields: Record<string, ErrorCode>) => fail("validation.invalid", { fields });

const clean = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");
const label = z
  .string()
  .transform(clean)
  .pipe(z.string().min(1, "validation.required").max(CUSTOM_FIELD_LIMITS.labelLength, "validation.too_long"));
const flags = {
  required: z.boolean(),
  visibleToTeachers: z.boolean(),
  visibleToHr: z.boolean(),
};

export const createStudentFieldSchema = z.strictObject({
  label,
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(label).max(CUSTOM_FIELD_LIMITS.options, "validation.too_long").optional(),
  ...flags,
});

export const updateStudentFieldSchema = z.strictObject({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  label,
  options: z
    .array(z.strictObject({ id: z.string().min(1).max(36).optional(), label }))
    .max(CUSTOM_FIELD_LIMITS.options, "validation.too_long")
    .optional(),
  ...flags,
});

export const reorderStudentFieldsSchema = z.strictObject({ ids: z.array(z.uuid()).max(CUSTOM_FIELD_LIMITS.activeFields) });
export const fieldVersionSchema = z.strictObject({ id: z.uuid(), version: z.coerce.number().int().min(1) });

const firstIssue = (e: z.ZodError): Record<string, ErrorCode> => {
  const out: Record<string, ErrorCode> = {};
  for (const i of e.issues) {
    const key = String(i.path[0] ?? "form");
    if (!out[key]) out[key] = /^[a-z_]+\.[a-z_]+$/.test(i.message) ? (i.message as ErrorCode) : "validation.invalid";
  }
  return out;
};

type PgErr = { code?: string; constraint_name?: string; constraint?: string; detail?: string; cause?: PgErr };
const pg = (e: unknown): PgErr => ((e as PgErr).cause ?? (e as PgErr)) as PgErr;
const constraintOf = (e: unknown) => {
  const c = pg(e);
  return { code: c.code, name: c.constraint_name ?? c.constraint, detail: c.detail };
};

/**
 * A write the database refused, as a result: the unique label, the limit of 20, the option rules. Anything else is
 * rethrown. Never runs more statements after it (the transaction is aborted): callers return at once.
 */
export function fieldWriteError(e: unknown): Result<never> | null {
  const { code, name } = constraintOf(e);
  if (code === "23505" && name === "custom_field_definition_tenant_active_label_key") return fail("student_fields.label_taken");
  if (code !== "23514") return null;
  if (name === "custom_field_limit") return fail("student_fields.limit_reached");
  if (name === "custom_field_options") return fail("student_fields.options_required");
  if (name === "custom_field_option_removed") return fail("conflict.stale");
  return null;
}

/**
 * A student write the guard refused (23514 student_custom_field_*), as a result keyed by field id when the key is a
 * known field; null for any other error. The key in DETAIL is `key=<key>`, never a value.
 */
export function studentFieldWriteError(e: unknown, idByKey: ReadonlyMap<string, string>): Result<never> | null {
  const { code, name, detail } = constraintOf(e);
  if (code !== "23514" || !name?.startsWith("student_custom_field_")) return null;
  if (name === "student_custom_field_inactive") return fail("conflict.stale");
  const id = idByKey.get(/key=(\S+)/.exec(detail ?? "")?.[1] ?? "");
  const field = id ? `customFields.${id}` : "customFields";
  return invalid({ [field]: name === "student_custom_field_required" ? "validation.required" : "validation.invalid" });
}

type Row = typeof customFieldDefinition.$inferSelect;

const toDefinition = (r: Row, valueCount = 0): StudentFieldDefinition => ({
  id: r.id,
  label: r.label,
  type: r.fieldType,
  options: r.fieldType === "list" ? r.options : [],
  required: r.required,
  visibleToTeachers: r.visibleToTeachers,
  visibleToHr: r.visibleToHr,
  sortOrder: r.sortOrder,
  status: r.status,
  version: r.version,
  archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
  valueCount,
});

const visibleTo = (r: { visibleToTeachers: boolean; visibleToHr: boolean }) => [...(r.visibleToTeachers ? (["teacher"] as const) : []), ...(r.visibleToHr ? (["hr"] as const) : [])];

const stateMetadata = (r: { fieldType: string; required: boolean; visibleToTeachers: boolean; visibleToHr: boolean; options: unknown[] }) => ({
  fieldType: r.fieldType,
  required: r.required,
  visibleTo: visibleTo(r),
  optionCount: r.options.length,
});

/** Settings list: fields in use in their order, removed fields last. */
export async function listStudentFields(deps: StudentFieldDeps, ctx: PermissionContext): Promise<StudentFieldDefinition[]> {
  authorize(ctx, "write", "student_fields", null, entity());
  const rows = await deps.tx
    .select()
    .from(customFieldDefinition)
    .where(and(eq(customFieldDefinition.tenantId, ctx.tenantId), eq(customFieldDefinition.entityType, "student")))
    .orderBy(
      sql`${customFieldDefinition.status} = 'archived'`,
      asc(customFieldDefinition.sortOrder),
      asc(customFieldDefinition.createdAt),
      asc(customFieldDefinition.id),
    );
  // How many students hold a value per field, at every branch (the owner reads them all); a record merged into another is not a student.
  const counts = await valueCounts(deps.tx, ctx.tenantId);
  return rows.map((r) => toDefinition(r, counts.get(r.id) ?? 0));
}

async function valueCounts(tx: Tx, tenantId: string): Promise<Map<string, number>> {
  const rows = (await tx.execute(sql`select d.id::text as id, count(s.id)::int as n
    from custom_field_definition d
    left join student s on s.tenant_id = d.tenant_id and s.status <> 'merged' and s.custom_fields ? d.key
    where d.tenant_id = ${tenantId}::uuid and d.entity_type = 'student'
    group by d.id`)) as unknown as { id: string; n: number }[];
  return new Map(rows.map((r) => [r.id, r.n]));
}

async function readField(tx: Tx, ctx: PermissionContext, id: string): Promise<Row | null> {
  const [row] = await tx
    .select()
    .from(customFieldDefinition)
    .where(and(eq(customFieldDefinition.tenantId, ctx.tenantId), eq(customFieldDefinition.id, id)))
    .for("update");
  return row ?? null;
}

const dupLabels = (labels: string[]) => new Set(labels.map((l) => l.toLowerCase())).size !== labels.length;

/** Adds a field, placed last. A list needs at least one option; the server makes the option ids. */
export async function createStudentField(deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "student_fields", null, entity());
  const parsed = createStudentFieldSchema.safeParse(raw);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const input = parsed.data;
  if (input.type !== "list" && input.options !== undefined && input.options.length > 0) return invalid({ options: "validation.invalid" });
  const labels = input.type === "list" ? (input.options ?? []) : [];
  if (input.type === "list" && labels.length === 0) return invalid({ options: "student_fields.options_required" });
  if (dupLabels(labels)) return invalid({ options: "student_fields.option_duplicate" });
  const options: CustomFieldOption[] = labels.map((l) => ({ id: randomUUID(), label: l, archived: false }));
  const { tx } = deps;
  const [{ next }] = (await tx.execute(
    sql`select coalesce(max(sort_order) + 1, 0)::int as next from custom_field_definition where tenant_id = ${ctx.tenantId}::uuid and entity_type = 'student'`,
  )) as unknown as { next: number }[];
  try {
    // A savepoint: a refused write (a taken name, the limit) answers a result and the request still commits.
    return await tx.transaction(async (sp) => {
      // Raw SQL: the app role may insert only some columns (0178), and a Drizzle insert names every column (as DEFAULT).
      const [row] = (await sp.execute(sql`insert into custom_field_definition
          (tenant_id, label, field_type, options, required, visible_to_teachers, visible_to_hr, sort_order)
        values (${ctx.tenantId}::uuid, ${input.label}, ${input.type}, ${JSON.stringify(options)}::jsonb, ${input.required},
                ${input.visibleToTeachers}, ${input.visibleToHr}, ${Math.min(next, 32_000)})
        returning id::text as id`)) as unknown as { id: string }[];
      await writeAudit(sp, {
        action: "student_field.created",
        entityType: "custom_field_definition",
        entityId: row.id,
        metadata: stateMetadata({ fieldType: input.type, required: input.required, visibleToTeachers: input.visibleToTeachers, visibleToHr: input.visibleToHr, options }),
        request: deps.request,
      });
      return ok({ id: row.id });
    });
  } catch (e) {
    const mapped = fieldWriteError(e);
    if (mapped) return mapped;
    throw e;
  }
}

/** Changes a field's label, options and flags (not its type). An option left out is archived. */
export async function updateStudentField(deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "student_fields", null, entity());
  const parsed = updateStudentFieldSchema.safeParse(raw);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const current = await readField(tx, ctx, input.id);
  if (!current) return fail("not_found");
  // A removed field is put back first; a stale version is a conflict.
  if (current.version !== input.version || current.status !== "active") return fail("conflict.stale");

  let options: CustomFieldOption[] = [];
  if (current.fieldType === "list") {
    const given = input.options ?? [];
    const known = new Map(current.options.map((o) => [o.id, o]));
    const keep = new Set<string>();
    for (const o of given) {
      if (o.id === undefined) continue;
      if (!known.has(o.id) || keep.has(o.id)) return invalid({ options: "validation.invalid" });
      keep.add(o.id);
    }
    if (given.length === 0) return invalid({ options: "student_fields.options_required" });
    if (dupLabels(given.map((o) => o.label))) return invalid({ options: "student_fields.option_duplicate" });
    // Existing options keep their place, and an archived one stays at the end of its group; new ones go last.
    const touched = new Map(given.filter((o) => o.id !== undefined).map((o) => [o.id!, o.label]));
    options = [
      ...given.filter((o) => o.id !== undefined).map((o) => ({ id: o.id!, label: o.label, archived: false })),
      ...given.filter((o) => o.id === undefined).map((o) => ({ id: randomUUID(), label: o.label, archived: false })),
      ...current.options.filter((o) => !touched.has(o.id)).map((o) => ({ id: o.id, label: o.label, archived: true })),
    ];
  } else if (input.options !== undefined && input.options.length > 0) return invalid({ options: "validation.invalid" });

  const changed: StudentFieldAuditField[] = [];
  if (current.label !== input.label) changed.push("label");
  if (current.fieldType === "list" && JSON.stringify(current.options) !== JSON.stringify(options)) changed.push("options");
  if (current.required !== input.required) changed.push("required");
  if (current.visibleToTeachers !== input.visibleToTeachers) changed.push("visibleToTeachers");
  if (current.visibleToHr !== input.visibleToHr) changed.push("visibleToHr");
  if (changed.length === 0) return ok({ id: current.id });
  try {
    // A savepoint: a refused write (a taken name, the limit) answers a result and the request still commits.
    return await tx.transaction(async (sp) => {
      const updated = await sp
        .update(customFieldDefinition)
        .set({
          label: input.label,
          options,
          required: input.required,
          visibleToTeachers: input.visibleToTeachers,
          visibleToHr: input.visibleToHr,
          version: sql`${customFieldDefinition.version} + 1`,
        })
        .where(and(eq(customFieldDefinition.id, current.id), eq(customFieldDefinition.version, input.version), eq(customFieldDefinition.status, "active")))
        .returning({ id: customFieldDefinition.id });
      if (updated.length === 0) return fail("conflict.stale");
      await writeAudit(sp, {
        action: "student_field.updated",
        entityType: "custom_field_definition",
        entityId: current.id,
        metadata: {
          ...stateMetadata({ fieldType: current.fieldType, required: input.required, visibleToTeachers: input.visibleToTeachers, visibleToHr: input.visibleToHr, options }),
          fields: changed,
        },
        request: deps.request,
      });
      return ok({ id: current.id });
    });
  } catch (e) {
    const mapped = fieldWriteError(e);
    if (mapped) return mapped;
    throw e;
  }
}

/** Sets the order of every field in use (all of them, once each). Audits the ones that moved. */
export async function reorderStudentFields(deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown): Promise<Result<null>> {
  authorize(ctx, "write", "student_fields", null, entity());
  const parsed = reorderStudentFieldsSchema.safeParse(raw);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const { ids } = parsed.data;
  const { tx } = deps;
  const active = await tx
    .select()
    .from(customFieldDefinition)
    .where(and(eq(customFieldDefinition.tenantId, ctx.tenantId), eq(customFieldDefinition.entityType, "student"), eq(customFieldDefinition.status, "active")))
    .orderBy(asc(customFieldDefinition.sortOrder), asc(customFieldDefinition.createdAt), asc(customFieldDefinition.id))
    .for("update");
  // The list is stale (a field was added or removed meanwhile) or not a permutation: reload.
  if (ids.length !== active.length || new Set(ids).size !== ids.length || !active.every((r) => ids.includes(r.id))) return fail("conflict.stale");
  const byId = new Map(active.map((r) => [r.id, r]));
  for (const [i, id] of ids.entries()) {
    const r = byId.get(id)!;
    if (r.sortOrder === i) continue;
    await tx
      .update(customFieldDefinition)
      .set({ sortOrder: i, version: sql`${customFieldDefinition.version} + 1` })
      .where(eq(customFieldDefinition.id, id));
    await writeAudit(tx, {
      action: "student_field.updated",
      entityType: "custom_field_definition",
      entityId: id,
      metadata: { ...stateMetadata({ ...r, fieldType: r.fieldType }), fields: ["sortOrder"] },
      request: deps.request,
    });
  }
  return ok(null);
}

async function setStatus(deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown, to: "active" | "archived"): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "student_fields", null, entity());
  const parsed = fieldVersionSchema.safeParse(raw);
  if (!parsed.success) return invalid(firstIssue(parsed.error));
  const { id, version } = parsed.data;
  const { tx } = deps;
  const current = await readField(tx, ctx, id);
  if (!current) return fail("not_found");
  if (current.version !== version || current.status === to) return fail("conflict.stale");
  try {
    // A savepoint: a refused write (a taken name, the limit) answers a result and the request still commits.
    return await tx.transaction(async (sp) => {
      // Put back at the end of the fields in use; removing keeps its place (it shows last anyway).
      const sortOrder =
        to === "active"
          ? (
              (await sp.execute(
                sql`select coalesce(max(sort_order) + 1, 0)::int as next from custom_field_definition where tenant_id = ${ctx.tenantId}::uuid and entity_type = 'student' and status = 'active'`,
              )) as unknown as { next: number }[]
            )[0].next
          : current.sortOrder;
      const updated = await sp
        .update(customFieldDefinition)
        .set({ status: to, sortOrder: Math.min(sortOrder, 32_000), version: sql`${customFieldDefinition.version} + 1` })
        .where(and(eq(customFieldDefinition.id, id), eq(customFieldDefinition.version, version)))
        .returning({ id: customFieldDefinition.id });
      if (updated.length === 0) return fail("conflict.stale");
      await writeAudit(sp, {
        action: to === "archived" ? "student_field.archived" : "student_field.restored",
        entityType: "custom_field_definition",
        entityId: id,
        metadata: {},
        request: deps.request,
      });
      return ok({ id });
    });
  } catch (e) {
    // Putting a field back can clash with a field in use that took its label, or pass the limit of 20.
    const mapped = fieldWriteError(e);
    if (mapped) return mapped;
    throw e;
  }
}

/** Removes a field: hidden everywhere, its values kept on the students. */
export const archiveStudentField = (deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown) => setStatus(deps, ctx, raw, "archived");

/** Puts a removed field back, with its values. */
export const restoreStudentField = (deps: StudentFieldDeps, ctx: PermissionContext, raw: unknown) => setStatus(deps, ctx, raw, "active");

// ---------------------------------------------------------------------------------------------
// Reading fields and values

/**
 * Fields in use as a form or the import mapping needs them, in order. The caller is authorized for `students`; the
 * database lets the student-records roles read the fields in use (teachers and HR only those marked visible).
 */
export async function studentFormFields(tx: Tx): Promise<StudentFormField[]> {
  const rows = await tx
    .select()
    .from(customFieldDefinition)
    .where(and(eq(customFieldDefinition.entityType, "student"), eq(customFieldDefinition.status, "active")))
    .orderBy(asc(customFieldDefinition.sortOrder), asc(customFieldDefinition.createdAt), asc(customFieldDefinition.id));
  return rows.map((r) => ({ id: r.id, key: r.key, label: r.label, type: r.fieldType, options: r.fieldType === "list" ? r.options : [], required: r.required }));
}

type DefRow = { id: string; label: string; type: Row["fieldType"]; options: CustomFieldOption[]; key?: string };

/** The value as shown: a list's option label (archived options too); null when empty or not understood. */
function displayValue(def: DefRow, v: unknown): CustomFieldValue | null {
  if (v === null || v === undefined || v === "") return null;
  if (def.type === "list") return def.options.find((o) => o.id === v)?.label ?? null;
  return typeof v === "string" || typeof v === "number" ? v : null;
}

/**
 * One student's values for display: fields in use in order, with the ones the student has no value for as null.
 * Removed fields are dropped (their values stay in the column, never read). The caller is authorized for `students`
 * read; the row is read under row-level security, so a student of another branch gives [].
 */
export async function studentFieldValues(tx: Tx, studentId: string): Promise<StudentFieldValue[]> {
  const fields = await studentFormFields(tx);
  if (fields.length === 0) return [];
  const [row] = (await tx.execute(sql`select custom_fields from student where id = ${studentId}::uuid`)) as unknown as { custom_fields: CustomFieldValues | null }[];
  if (!row) return [];
  const values = row.custom_fields ?? {};
  return fields.map((f) => ({
    fieldId: f.id,
    label: f.label,
    type: f.type,
    value: displayValue({ id: f.id, label: f.label, type: f.type, options: f.options }, values[f.key]),
  }));
}

/** The raw form values of a student, by field id (a list: the option id), for an edit form. Fields in use only. */
export async function studentFieldFormValues(tx: Tx, studentId: string): Promise<Record<string, string>> {
  const fields = await studentFormFields(tx);
  if (fields.length === 0) return {};
  const [row] = (await tx.execute(sql`select custom_fields from student where id = ${studentId}::uuid`)) as unknown as { custom_fields: CustomFieldValues | null }[];
  const values = row?.custom_fields ?? {};
  return Object.fromEntries(fields.map((f) => [f.id, values[f.key] === undefined ? "" : String(values[f.key])]));
}

type FieldRow = { student_id: string; field_id: string; value: unknown };

/** Groups rows of the two database functions by student: only fields with a value, in the order of `defs`. */
async function groupByStudent(tx: Tx, rows: FieldRow[]): Promise<Map<string, StudentFieldValue[]>> {
  const out = new Map<string, StudentFieldValue[]>();
  if (rows.length === 0) return out;
  // Labels and options as the caller reads them: the policy keeps out fields the role may not see.
  const defs = await tx
    .select()
    .from(customFieldDefinition)
    .where(and(eq(customFieldDefinition.entityType, "student"), eq(customFieldDefinition.status, "active")))
    .orderBy(asc(customFieldDefinition.sortOrder), asc(customFieldDefinition.createdAt), asc(customFieldDefinition.id));
  const order = new Map(defs.map((d, i) => [d.id, i]));
  const byId = new Map(defs.map((d) => [d.id, d]));
  for (const r of rows) {
    const d = byId.get(r.field_id);
    if (!d) continue;
    const value = displayValue({ id: d.id, label: d.label, type: d.fieldType, options: d.options }, r.value);
    if (value === null) continue;
    const list = out.get(r.student_id) ?? [];
    list.push({ fieldId: d.id, label: d.label, type: d.fieldType, value });
    out.set(r.student_id, list);
  }
  for (const list of out.values()) list.sort((a, b) => order.get(a.fieldId)! - order.get(b.fieldId)!);
  return out;
}

/** Values of the students of one session, by student id: teacher (own or covered session), HR (its branches), office. */
export async function sessionStudentFieldValues(tx: Tx, sessionId: string): Promise<Map<string, StudentFieldValue[]>> {
  const rows = (await tx.execute(sql`select student_id, field_id, value from app_session_student_custom_fields(${sessionId}::uuid)`)) as unknown as FieldRow[];
  return groupByStudent(tx, rows);
}

/**
 * Values of the students of one class on a day (`YYYY-MM-DD`, default today in the center's time zone), by student id.
 * HR has no class roster, so it gets nothing here.
 */
export async function classStudentFieldValues(tx: Tx, classId: string, on?: string): Promise<Map<string, StudentFieldValue[]>> {
  const day = on ? sql`${on}::date` : sql`(now() at time zone (select time_zone from tenant where id = app_current_tenant_id()))::date`;
  const rows = (await tx.execute(sql`select student_id, field_id, value from app_class_student_custom_fields(${classId}::uuid, ${day})`)) as unknown as FieldRow[];
  return groupByStudent(tx, rows);
}

/** `(custom_fields - $remove::text[]) || $set::jsonb`: the keys are `f_<hex>` from the database, the values bound. */
export function customFieldsPatch(patch: StudentFieldPatch) {
  const remove = patch.remove.length > 0 ? sql`array[${sql.join(patch.remove.map((k) => sql`${k}`), sql`, `)}]::text[]` : sql`'{}'::text[]`;
  return sql`(${student.customFields} - ${remove}) || ${JSON.stringify(patch.set)}::jsonb`;
}
