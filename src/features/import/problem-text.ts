// Vietnamese text for check problems (messages/vi.json, import.check.problems). Used by the
// wizard and by the error file, so both say the same thing.
import type { Problem } from "./check";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * `customFieldLabel` names a problem of one of the center's own fields (#172) by its key; a field removed since has no
 * label and shows as "—".
 */
export function describeProblem(t: Translate, p: Problem, branchName: (id: string) => string, customFieldLabel: (key: string) => string | null = () => null): string {
  return t(`check.problems.${p.code}`, {
    field: p.customField !== undefined ? (customFieldLabel(p.customField) ?? "—") : p.field ? t(`fields.${p.field}`) : "",
    row: p.otherRow ?? 0,
    code: p.studentCode ?? "—",
    branch: p.branchId ? branchName(p.branchId) : "—",
    value: p.value ?? "—",
  });
}
