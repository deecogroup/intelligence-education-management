// Owner branch comparison (issue #160): one row per branch, one value per registry figure, and the best and worst branches of
// each figure. Pure. It reuses `buildMoneyOverview` and `buildStudentsOverview` as they are (called with one month) and never
// recomputes a rule. A figure that cannot be worked out is null: shown "–", never marked, last when sorting (defaults row 385).
import type { CompareColumn, CompareFigure } from "./compare-figures";
import type { OwnerMoneyOverview } from "./money-model";
import { zeroMoney } from "./money-model";
import type { OwnerStudentsOverview } from "./students-model";
import { zeroFigures } from "./students-model";
import type { OwnerTeachingOverview } from "./teaching-model";
import { zeroTeaching } from "./teaching-model";

/** One row of the comparison: a branch, a course or a level (`id` is the branch id, the course id or the level key). */
export type CompareRow = { id: string; name: string; values: Record<string, number | null> };
export type CompareExtremes = Record<string, { best: string[]; worst: string[] }>;
/** Where each figure of each row opens (null: nowhere): `drills[rowId][figureKey]`. */
export type CompareDrills = Record<string, Record<string, string | null>>;

export function buildComparison(input: {
  branches: { id: string; name: string }[];
  money: OwnerMoneyOverview;
  students: OwnerStudentsOverview;
  /** One month (the chosen one), built by `buildTeachingOverview(..., months: [month])`. */
  teaching: OwnerTeachingOverview;
  figures: readonly CompareFigure[];
}): { rows: CompareRow[]; extremes: CompareExtremes; drills: CompareDrills } {
  const { branches, money, students, teaching, figures } = input;
  const moneyMonth = money.months.find((m) => m.month === money.month);
  const studentsMonth = students.months.find((m) => m.month === students.month);
  const teachingMonth = teaching.months.find((m) => m.month === teaching.month);
  const drills: CompareDrills = {};
  const rows: CompareRow[] = branches.map((b) => {
    const f = { money: moneyMonth?.byBranch[b.id] ?? zeroMoney(), students: studentsMonth?.byBranch[b.id] ?? zeroFigures(), teaching: teachingMonth?.byBranch[b.id] ?? zeroTeaching(), overdueVnd: money.overdue.byBranch[b.id]?.total.amountVnd ?? 0, zalo: teaching.zalo?.byBranch[b.id] ?? null };
    const values = Object.fromEntries(figures.map((fig) => [fig.key, fig.value(f)]));
    drills[b.id] = Object.fromEntries(figures.map((fig) => [fig.key, fig.drill(money.month, b.id, values[fig.key], f)]));
    return { id: b.id, name: b.name, values };
  });

  const extremes = extremesOf(rows, figures);
  return { rows, extremes, drills };
}

/**
 * The best and worst rows of each figure (defaults rows 384 and 385): ties are all marked, nothing is marked with fewer than two
 * values or when all are equal. `unmarkedIds` (the course comparison's "no level set" row, row 462) are left out of the
 * comparison and never marked.
 */
export function extremesOf(rows: readonly CompareRow[], figures: readonly Pick<CompareColumn, "key" | "better">[], unmarkedIds: readonly string[] = []): CompareExtremes {
  const extremes: CompareExtremes = {};
  for (const fig of figures) {
    const have = rows.filter((r) => !unmarkedIds.includes(r.id) && r.values[fig.key] !== null && r.values[fig.key] !== undefined).map((r) => ({ id: r.id, v: r.values[fig.key] as number }));
    const none = { best: [] as string[], worst: [] as string[] };
    extremes[fig.key] = none;
    if (have.length < 2) continue;
    const hi = Math.max(...have.map((h) => h.v));
    const lo = Math.min(...have.map((h) => h.v));
    if (hi === lo) continue;
    const top = have.filter((h) => h.v === hi).map((h) => h.id);
    const bottom = have.filter((h) => h.v === lo).map((h) => h.id);
    extremes[fig.key] = fig.better === "higher" ? { best: top, worst: bottom } : { best: bottom, worst: top };
  }
  return extremes;
}

/** Nulls last (whatever the direction), then by name (Vietnamese order), then by id. */
export function sortRows(rows: readonly CompareRow[], key: string, dir: "asc" | "desc"): CompareRow[] {
  return [...rows].sort((a, b) => {
    const x = a.values[key] ?? null;
    const y = b.values[key] ?? null;
    if (x === null && y !== null) return 1;
    if (x !== null && y === null) return -1;
    if (x !== null && y !== null && x !== y) return dir === "asc" ? x - y : y - x;
    return a.name.localeCompare(b.name, "vi") || a.id.localeCompare(b.id);
  });
}
