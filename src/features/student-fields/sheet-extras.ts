import "server-only";
import type { Tx } from "@/db";
import { studentFieldsEnabled } from "./flag";
import { displayFieldValue } from "./display";
import { sessionStudentFieldValues, studentFormFields } from "./service";
import type { SheetExtras } from "./types";

/**
 * The center's own student fields on a session's attendance sheet (#172, behind FEATURE_STUDENT_FIELDS): the columns the
 * reader may see and each student's values as text. The database decides what a role may read (a teacher of the
 * session: fields marked for teachers; HR of the branch: fields marked for HR; office: all in use), so a field not
 * visible to the reader is not even loaded. Null when the flag is off or the reader sees no field.
 */
export async function loadSheetExtras(tx: Tx, sessionId: string): Promise<SheetExtras | null> {
  if (!studentFieldsEnabled()) return null;
  const columns = await studentFormFields(tx);
  if (columns.length === 0) return null;
  const byStudent = await sessionStudentFieldValues(tx, sessionId);
  const values: SheetExtras["values"] = {};
  for (const [studentId, list] of byStudent) values[studentId] = Object.fromEntries(list.map((v) => [v.fieldId, displayFieldValue(v)]));
  return { columns: columns.map((c) => ({ id: c.id, label: c.label })), values };
}
