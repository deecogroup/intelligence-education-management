// Owner course and level comparison (issue #505): rows from the earned lines, the student cells and the courses. Pure. A row is a
// course, or a level (the courses with the same `course.level` text, without regard to case and spaces, defaults row 462). The
// level "no level set" is listed but never marked best or worst. A course or level is listed when any of the four
// figures is not 0 (earned revenue can be negative after a refund, and the rows must still add up to the branch total). Best and worst use `extremesOf`, so ties and direction follow rows 384 and 385.
import type { EarnedTuitionLine } from "@/modules/records";
import { levelKeyOf, NO_LEVEL_KEY } from "@/features/student-reports/level-key";
import type { CompareBy, GroupFigures } from "./compare-group-figures";
import { GROUP_FIGURES, zeroGroupFigures } from "./compare-group-figures";
import { extremesOf, type CompareDrills, type CompareExtremes, type CompareRow } from "./compare-model";

export type GroupCourse = { id: string; name: string; level: string | null };
export type GroupCell = { groupKey: string; active: number; newCount: number; leftCount: number };

/** The group a course is in for a view: its own id, or its level key. */
export const groupKeyOf = (by: "course" | "level", c: GroupCourse): string => (by === "course" ? c.id : levelKeyOf(c.level));

/** The two arrays getStudentGroupMonth joins on. */
export const groupsOf = (by: "course" | "level", courses: readonly GroupCourse[]) => courses.map((c) => ({ courseId: c.id, groupKey: groupKeyOf(by, c) }));

export type GroupComparison = { rows: CompareRow[]; extremes: CompareExtremes; drills: CompareDrills };

export function buildGroupComparison(input: {
  by: "course" | "level";
  month: string;
  /** The branch filter of the page (null: all the user's branches), carried into the drill-down links. */
  branchId: string | null;
  courses: readonly GroupCourse[];
  earnedLines: readonly Pick<EarnedTuitionLine, "courseId" | "earnedInPeriodVnd">[];
  cells: readonly GroupCell[];
  /** The name of the "no level set" row (from the i18n files). */
  noLevelLabel: string;
}): GroupComparison {
  const { by, month, branchId, courses } = input;
  const keyOfCourse = new Map(courses.map((c) => [c.id, groupKeyOf(by, c)]));
  const figures = new Map<string, GroupFigures>();
  const at = (key: string) => {
    let f = figures.get(key);
    if (!f) figures.set(key, (f = zeroGroupFigures()));
    return f;
  };
  for (const l of input.earnedLines) {
    const key = keyOfCourse.get(l.courseId);
    if (key !== undefined) at(key).earnedVnd += l.earnedInPeriodVnd ?? 0;
  }
  for (const c of input.cells) {
    const f = at(c.groupKey);
    f.active = c.active;
    f.new = c.newCount;
    f.left = c.leftCount;
  }
  // The name of a group: the course's name, or the level's text as written on the first course (by name) that has it.
  const names = new Map<string, string>();
  for (const c of [...courses].sort((a, b) => a.name.localeCompare(b.name, "vi") || a.id.localeCompare(b.id))) {
    const key = groupKeyOf(by, c);
    if (names.has(key)) continue;
    names.set(key, by === "course" ? c.name : key === NO_LEVEL_KEY ? input.noLevelLabel : (c.level ?? "").trim().replace(/\s+/gu, " "));
  }
  const drills: CompareDrills = {};
  const rows: CompareRow[] = [];
  for (const [key, f] of figures) {
    if (GROUP_FIGURES.every((g) => g.value(f) === 0)) continue;
    const name = names.get(key);
    if (name === undefined) continue;
    const values = Object.fromEntries(GROUP_FIGURES.map((g) => [g.key, g.value(f)]));
    const narrow = by === "course" ? { courseId: key } : { level: key };
    drills[key] = Object.fromEntries(GROUP_FIGURES.map((g) => [g.key, g.drill(month, branchId, narrow, g.value(f))]));
    rows.push({ id: key, name, values });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, "vi") || a.id.localeCompare(b.id));
  return { rows, extremes: extremesOf(rows, GROUP_FIGURES, by === "level" ? [NO_LEVEL_KEY] : []), drills };
}

export type { CompareBy };
