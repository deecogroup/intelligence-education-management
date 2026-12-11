// Vietnamese text for check problems (messages/vi.json, import.check.problems). Used by the
// wizard and by the error file, so both say the same thing.
import type { Problem } from "./check";

type Translate = (key: string, values?: Record<string, string | number>) => string;

export function describeProblem(t: Translate, p: Problem, branchName: (id: string) => string): string {
  return t(`check.problems.${p.code}`, {
    field: p.field ? t(`fields.${p.field}`) : "",
    row: p.otherRow ?? 0,
    code: p.studentCode ?? "—",
    branch: p.branchId ? branchName(p.branchId) : "—",
    value: p.value ?? "—",
  });
}
