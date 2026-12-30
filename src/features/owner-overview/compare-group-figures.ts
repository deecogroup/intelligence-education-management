// Owner course and level comparison (issue #505, defaults rows 460 to 463): the figures that can be worked out per course and
// level. Four only (the owner's decision of 2026-12-27): revenue earned, students studying, new students, students who left.
// Everything else is per branch only and is left out of these views, never shown as 0. Pure. Unit, direction and label come from
// the branch registry entry of the same key, so a figure reads and is marked the same way in every view.
import { earnedQuery } from "@/features/finance-reports/earned-chart";
import { studentReportListQuery } from "@/features/student-reports/params";
import { figureByKey, figuresOn, type CompareColumn, type CompareFigure, type FigureFlags } from "./compare-figures";

export type CompareBy = "branch" | "course" | "level";
export const COMPARE_BY: readonly CompareBy[] = ["branch", "course", "level"];
export const GROUP_FIGURE_KEYS = ["earnedVnd", "active", "new", "left"] as const;
export type GroupFigureKey = (typeof GROUP_FIGURE_KEYS)[number];

/** What one course or level holds for the chosen month. */
export type GroupFigures = Record<GroupFigureKey, number>;
export const zeroGroupFigures = (): GroupFigures => ({ earnedVnd: 0, active: 0, new: 0, left: 0 });

export type GroupFigure = CompareColumn & {
  key: GroupFigureKey;
  resource: CompareFigure["resource"];
  value(f: GroupFigures): number;
  /** Where the figure opens for one course or level (`narrow`: the list filter) in the month and branch; null for 0. */
  drill(month: string, branchId: string | null, narrow: { courseId?: string; level?: string }, value: number | null): string | null;
};

const STUDENT_LIST = "/staff/reports/students/list";

function group(key: GroupFigureKey): GroupFigure {
  const base = figureByKey(key);
  if (!base) throw new Error(`unknown compare figure ${key}`);
  return {
    key,
    unit: base.unit,
    better: base.better,
    labelKey: base.labelKey,
    resource: base.resource,
    value: (f) => f[key],
    drill: (month, branchId, narrow, value) => {
      if (value === null || value <= 0) return null;
      // Revenue earned opens the month's earned and outstanding report, which already breaks down by course (no course filter yet).
      if (key === "earnedVnd") return `/staff/reports/earned-outstanding${earnedQuery({ branchId, month })}`;
      return `${STUDENT_LIST}${studentReportListQuery({ kind: key, month, branchId, from: month, to: month, courseId: narrow.courseId ?? null, level: narrow.level ?? null })}`;
    },
  };
}

export const GROUP_FIGURES: readonly GroupFigure[] = GROUP_FIGURE_KEYS.map(group);

/** The figures of a view: the whole registry for branches, the four for courses and levels. */
export function figuresFor(by: CompareBy, flags: FigureFlags = { zaloLinking: false }): readonly CompareColumn[] {
  return by === "branch" ? figuresOn(flags) : GROUP_FIGURES;
}
