// Vietnamese text for check problems (messages/vi.json, import.check.problems). Used by the
// wizard and by the error file, so both say the same thing.
import type { ImportKind } from "@/db/schema";
import type { Problem } from "./check";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * Codes whose meaning differs in the teacher, room and class files (#177) from the student files they were
 * first written for: they read `import.check.problemsByKind.<kind>.<code>` instead.
 */
const KIND_TEXTS: Partial<Record<ImportKind, ReadonlySet<string>>> = {
  teachers: new Set(["likelyDuplicateRow"]),
  rooms: new Set(["likelyDuplicateRow"]),
  classes: new Set(["likelyDuplicateRow", "enrolmentAmbiguous"]),
};

/**
 * `customFieldLabel` names a problem of one of the center's own fields (#172) by its key; a field removed since has no
 * label and shows as "—".
 */
export function describeProblem(t: Translate, p: Problem, branchName: (id: string) => string, kind?: ImportKind, customFieldLabel: (key: string) => string | null = () => null): string {
  const own = kind !== undefined && KIND_TEXTS[kind]?.has(p.code);
  return t(own ? `check.problemsByKind.${kind}.${p.code}` : `check.problems.${p.code}`, {
    field: p.customField !== undefined ? (customFieldLabel(p.customField) ?? "—") : p.field ? t(`fields.${p.field}`) : "",
    row: p.otherRow ?? 0,
    code: p.studentCode ?? "—",
    branch: p.branchId ? branchName(p.branchId) : "—",
    value: p.value ?? "—",
    reason: p.reason ?? "",
  });
}
