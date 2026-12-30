// The center's own student fields (#172, ADR 0025): value rules shared by the student form and the import
// check. Pure, client-safe. The database checks the same rules again (app_custom_field_value_ok, 0178).
import { CUSTOM_FIELD_LIMITS, type CustomFieldValue } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import type { StudentFieldsFormInput, StudentFormField } from "./types";

const tidy = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");

/** Lower case without accents: how a header or a list cell is matched to a label. */
export const foldLabel = (s: string) =>
  tidy(s)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();

export type FieldValueResult = { ok: true; value: CustomFieldValue | null } | { ok: false; error: ErrorCode };

const NUMBER_TEXT = /^-?\d{1,12}([.,]\d{1,4})?$/;

/** A real calendar day `YYYY-MM-DD` with a year the database accepts. */
export function isFieldDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1];
  if (y < CUSTOM_FIELD_LIMITS.minYear || y > CUSTOM_FIELD_LIMITS.maxYear) return false;
  const d = new Date(Date.UTC(y, +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === y && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/**
 * One typed value from what a person typed. "" = empty (null). A list value is the option id of an option in use.
 * Numbers: digits with an optional decimal part (point or comma), no thousands separators.
 */
export function parseFieldValue(field: Pick<StudentFormField, "type" | "options">, raw: string): FieldValueResult {
  if (field.type === "list") {
    const id = raw.trim();
    if (id === "") return { ok: true, value: null };
    return field.options.some((o) => o.id === id && !o.archived) ? { ok: true, value: id } : { ok: false, error: "student_fields.invalid_option" };
  }
  const v = tidy(raw);
  if (v === "") return { ok: true, value: null };
  if (field.type === "text") {
    return v.length > CUSTOM_FIELD_LIMITS.textLength ? { ok: false, error: "validation.too_long" } : { ok: true, value: v };
  }
  if (field.type === "date") return isFieldDate(v) ? { ok: true, value: v } : { ok: false, error: "students.invalid_date" };
  if (!NUMBER_TEXT.test(v)) return { ok: false, error: "student_fields.invalid_number" };
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) && Math.abs(n) <= CUSTOM_FIELD_LIMITS.numberAbs ? { ok: true, value: n === 0 ? 0 : n } : { ok: false, error: "student_fields.invalid_number" };
}

export type StudentFieldPatch = { set: Record<string, CustomFieldValue>; remove: string[] };

export type ParsedStudentFieldValues = ({ ok: true } & StudentFieldPatch) | { ok: false; errors: Record<string, ErrorCode> };

/**
 * The form's raw values (by field id) as a patch by key: `set` the filled ones, `remove` the emptied ones. Fields not
 * sent are left as they are, unless `requireAll`: then every required field must be sent and filled. A required field
 * sent empty is always `validation.required`. An id that is not a field in use (removed meanwhile, another center's) is
 * `conflict.stale`: reload the form. Errors are keyed `customFields.<field id>`.
 */
export function parseStudentFieldValues(
  fields: readonly StudentFormField[],
  input: StudentFieldsFormInput,
  opts: { requireAll: boolean },
): ParsedStudentFieldValues {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const errors: Record<string, ErrorCode> = {};
  const set: Record<string, CustomFieldValue> = {};
  const remove: string[] = [];
  for (const id of Object.keys(input)) {
    if (!byId.has(id)) errors[`customFields.${id}`] = "conflict.stale";
  }
  for (const f of fields) {
    const sent = Object.hasOwn(input, f.id);
    if (!sent) {
      if (opts.requireAll && f.required) errors[`customFields.${f.id}`] = "validation.required";
      continue;
    }
    if (typeof input[f.id] !== "string") {
      errors[`customFields.${f.id}`] = "validation.invalid";
      continue;
    }
    const r = parseFieldValue(f, input[f.id]);
    if (!r.ok) errors[`customFields.${f.id}`] = r.error;
    else if (r.value === null) {
      if (f.required) errors[`customFields.${f.id}`] = "validation.required";
      else remove.push(f.key);
    } else set[f.key] = r.value;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, set, remove };
}
