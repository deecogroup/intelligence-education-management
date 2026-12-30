// The center's own student fields (issue #172, ADR 0025): the shared contract. Types only; the service
// signatures and rules are in docs/specs/architecture.md, "Migrated: custom student fields". Client-safe.
import type { CustomFieldOption, CustomFieldStatus, CustomFieldType, CustomFieldValue } from "@/db/schema";

/** A field as the settings screen shows it (owner; removed fields too). */
export type StudentFieldDefinition = {
  id: string;
  label: string;
  type: CustomFieldType;
  /** `list` only, else []. In display order; archived ones are kept for students who have them. */
  options: CustomFieldOption[];
  required: boolean;
  visibleToTeachers: boolean;
  visibleToHr: boolean;
  sortOrder: number;
  status: CustomFieldStatus;
  version: number;
  /** When it was removed (ISO instant); null while in use. */
  archivedAt: string | null;
  /** How many students (any branch of the center) have a value for it; kept after a removal. */
  valueCount: number;
};

/** A field in use as a form or the import mapping needs it. `key` is the key in student.custom_fields. */
export type StudentFormField = Pick<StudentFieldDefinition, "id" | "label" | "type" | "options" | "required"> & { key: string };

/** One field with a student's value, for display: active fields the reader may see, in order. */
export type StudentFieldValue = {
  fieldId: string;
  label: string;
  type: CustomFieldType;
  /** text; number; `YYYY-MM-DD`; for `list` the option's label (also of an archived option). null = empty. */
  value: CustomFieldValue | null;
};

export type CreateStudentFieldInput = {
  label: string;
  type: CustomFieldType;
  /** `list` only: labels in order; the server makes the ids. */
  options?: string[];
  required: boolean;
  visibleToTeachers: boolean;
  visibleToHr: boolean;
};

/** The type cannot change. An existing option left out of `options` is archived, not removed. */
export type UpdateStudentFieldInput = {
  id: string;
  version: number;
  label: string;
  /** `list` only: an existing option by id (its label may change), or a new one without id. */
  options?: { id?: string; label: string }[];
  required: boolean;
  visibleToTeachers: boolean;
  visibleToHr: boolean;
};

/**
 * Raw form values by field id: what the user typed ("" = empty; a list: the option id). Fields not sent
 * stay as they are. Field errors come back as `customFields.<field id>`.
 */
export type StudentFieldsFormInput = Record<string, string>;

/** The fields on an attendance sheet (#172): the columns the reader may see, and each student's values as text by field id ("" = none). */
export type SheetExtras = {
  columns: { id: string; label: string }[];
  values: Record<string, Record<string, string>>;
};
