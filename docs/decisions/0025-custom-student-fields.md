# 0025 – Custom student fields

**Status:** Proposed (architect, issue #172). Only the owner can change this to Accepted.

## Context

Each center tracks a few student details of its own (for example the school shift). The owner decided
(2026-12-27) to build a generic version: the owner adds fields in settings, no field exists before that and
there is no preset list. Four needs shape the design:
- a field has a label, a type (text, number, date, list) and a required flag;
- teachers and HR do not see a field unless it is marked visible to them;
- a removed field keeps its values but is hidden;
- the import mapping offers the fields.

Record `0005` already fixed the frame: definitions in `custom_field_definition`, values in
`student.custom_fields` (jsonb, there since migration 0004, always empty so far).

## Options for the values

1. **A value table**, one row per student and field, with row security per field. The database could then
   hide single fields from any role. It needs a second write path in the student form, import undo, merge and
   export, which already handle `student.custom_fields`.
2. **The jsonb column on `student`.** One row to read and save, covered by the version check, import undo
   stamps and merge. Row security works per row, not per key, so per-role visibility needs another way.

## Decision

Option 2. Teachers and HR cannot read any `student` row (since 0004), so the column is already closed to
them. They get values only through two database functions that return just the fields marked visible.

- **Visibility has two flags**, `visible_to_teachers` and `visible_to_hr`, both off for a new field. The
  policy on the definitions hides even the label of a field that is not marked.
- **Which students** a teacher or HR gets values for is decided by the existing roster functions: a teacher's
  own or covered sessions and classes, and for HR the sessions of its branches.
- **The database checks every changed value** with a trigger on `student`: the field is in use at this
  center, the value fits the type, a list value is an option in use. Values that did not change are not
  checked, so removed fields and options keep theirs.
- **Removing is archiving.** The app cannot delete a definition. A removed field can be put back, with its
  values.
- **The type never changes.** The owner removes the field and adds a new one.
- **List values store the option's id**, so rewording an option changes it everywhere. An option is
  archived, never removed.
- **Required** is enforced by the student form. The database only refuses to empty a required value. It does
  not refuse a student without one, because a quick enquiry, an import and every student saved before the
  field existed would otherwise fail.
- **Limits:** 20 fields in use, 50 options, 500 characters of text, numbers up to 12 digits with 4 decimals.

## Consequences

- The office roles that read a student row (owner, branch manager, sales, accountant) can technically read
  the values of removed fields in the raw column. Every read function must drop them. The database does not
  do it.
- Custom fields are for display, filtering and export. Anything that drives money, rights, schedules or
  messages gets a real column (`0005`).
- No limit is a tenant setting. Raising one needs a migration.
- Parents and students do not see custom fields. The portal does not read them.
- The owner's data export contains both the definitions and the values, removed ones included.
