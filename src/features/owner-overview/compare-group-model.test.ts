import { describe, expect, it } from "vitest";
import { GROUP_FIGURES, figuresFor, GROUP_FIGURE_KEYS } from "./compare-group-figures";
import { buildGroupComparison, groupKeyOf, groupsOf, type GroupCell, type GroupCourse } from "./compare-group-model";
import { extremesOf } from "./compare-model";
import { NO_LEVEL_KEY, levelKeyOf } from "@/features/student-reports/level-key";

const C1: GroupCourse = { id: "c1", name: "Khóa A", level: "A1" };
const C2: GroupCourse = { id: "c2", name: "Khóa B", level: " a1 " };
const C3: GroupCourse = { id: "c3", name: "Khóa C", level: "B1" };
const C4: GroupCourse = { id: "c4", name: "Khóa D", level: null };
const C5: GroupCourse = { id: "c5", name: "Khóa E", level: "   " };
const COURSES = [C3, C2, C1, C4, C5];
const cell = (groupKey: string, active: number, newCount: number, leftCount: number): GroupCell => ({ groupKey, active, newCount, leftCount });
const MONTH = "2026-11";
const base = { month: MONTH, branchId: null as string | null, courses: COURSES, noLevelLabel: "Chưa đặt trình độ" };

describe("level keys", () => {
  it("groups A1 and ' a1 ' and keeps a missing or blank level apart", () => {
    expect(levelKeyOf("A1")).toBe(levelKeyOf(" a1 "));
    expect(levelKeyOf(null)).toBe(NO_LEVEL_KEY);
    expect(levelKeyOf("  ")).toBe(NO_LEVEL_KEY);
    expect(groupKeyOf("course", C1)).toBe("c1");
    expect(groupsOf("level", [C1, C2]).map((g) => g.groupKey)).toEqual(["a1", "a1"]);
  });
});

describe("the figures of the course and level views", () => {
  it("are the four the owner chose, with the branch registry's unit and direction", () => {
    expect(GROUP_FIGURE_KEYS).toEqual(["earnedVnd", "active", "new", "left"]);
    expect(figuresFor("course").map((f) => f.key)).toEqual(["earnedVnd", "active", "new", "left"]);
    expect(figuresFor("branch").length).toBeGreaterThan(20);
    expect(GROUP_FIGURES.find((f) => f.key === "left")).toMatchObject({ better: "lower", unit: "count" });
    expect(GROUP_FIGURES.find((f) => f.key === "earnedVnd")).toMatchObject({ better: "higher", unit: "vnd" });
  });
  it("open the list of their kind with the course or level, and earned opens the month's report", () => {
    const [earned, active, , left] = GROUP_FIGURES;
    expect(active.drill(MONTH, "b1", { courseId: "c1" }, 3)).toBe("/staff/reports/students/list?kind=active&month=2026-11&course=c1&branch=b1&from=2026-11&to=2026-11");
    expect(left.drill(MONTH, null, { level: "a1" }, 2)).toBe("/staff/reports/students/list?kind=left&month=2026-11&level=a1&from=2026-11&to=2026-11");
    expect(earned.drill(MONTH, "b1", { courseId: "c1" }, 100)).toMatch(/^\/staff\/reports\/earned-outstanding\?/);
    expect(earned.drill(MONTH, "b1", { courseId: "c1" }, 100)).not.toContain("course");
    expect(left.drill(MONTH, null, { courseId: "c1" }, 0)).toBeNull();
  });
});

describe("buildGroupComparison, by course", () => {
  const cells = [cell("c1", 5, 2, 1), cell("c3", 2, 0, 0), cell("c4", 0, 0, 0)];
  const lines = [
    { courseId: "c1", earnedInPeriodVnd: 1_000_000 },
    { courseId: "c1", earnedInPeriodVnd: 500_000 },
    { courseId: "c2", earnedInPeriodVnd: 700_000 },
    { courseId: "c2", earnedInPeriodVnd: null },
    { courseId: "gone", earnedInPeriodVnd: 9 },
  ];
  const out = buildGroupComparison({ ...base, by: "course", earnedLines: lines, cells });
  it("lists the courses with a figure that is not 0 only, by name", () => {
    expect(out.rows.map((r) => r.id)).toEqual(["c1", "c2", "c3"]);
    expect(out.rows[0].values).toEqual({ earnedVnd: 1_500_000, active: 5, new: 2, left: 1 });
    expect(out.rows[1].values).toEqual({ earnedVnd: 700_000, active: 0, new: 0, left: 0 });
  });
  it("marks best and worst, ties all marked, lower is better for students who left", () => {
    expect(out.extremes.earnedVnd).toEqual({ best: ["c1"], worst: ["c3"] }); // c3 earns 0 but is listed (2 studying)
    expect(out.extremes.active).toEqual({ best: ["c1"], worst: ["c2"] });
    expect(out.extremes.left).toEqual({ best: ["c2", "c3"], worst: ["c1"] });
  });
  it("links each figure to its list, nothing for 0", () => {
    expect(out.drills.c1.active).toContain("kind=active");
    expect(out.drills.c1.active).toContain("course=c1");
    expect(out.drills.c2.active).toBeNull();
    expect(out.drills.c1.earnedVnd).toContain("/staff/reports/earned-outstanding");
  });
});

describe("buildGroupComparison, by level", () => {
  const cells = [cell("a1", 4, 1, 1), cell("b1", 1, 0, 0), cell(NO_LEVEL_KEY, 9, 0, 0)];
  const lines = [
    { courseId: "c1", earnedInPeriodVnd: 100 },
    { courseId: "c2", earnedInPeriodVnd: 200 },
    { courseId: "c4", earnedInPeriodVnd: 50 },
    { courseId: "c5", earnedInPeriodVnd: 25 },
  ];
  const out = buildGroupComparison({ ...base, by: "level", earnedLines: lines, cells });
  it("adds the earned lines of every course of a level and names it after its first course by name", () => {
    expect(out.rows.map((r) => r.name)).toEqual(["A1", "B1", "Chưa đặt trình độ"].sort((a, b) => a.localeCompare(b, "vi")));
    const a1 = out.rows.find((r) => r.id === "a1")!;
    expect(a1.name).toBe("A1");
    expect(a1.values.earnedVnd).toBe(300);
    expect(out.rows.find((r) => r.id === NO_LEVEL_KEY)!.values.earnedVnd).toBe(75);
  });
  it("never marks the row without a level, nor lets it decide the others' marks", () => {
    for (const k of GROUP_FIGURE_KEYS) {
      expect(out.extremes[k].best).not.toContain(NO_LEVEL_KEY);
      expect(out.extremes[k].worst).not.toContain(NO_LEVEL_KEY);
    }
    // 9 students without a level would be best; the marks are between A1 (4) and B1 (1).
    expect(out.extremes.active).toEqual({ best: ["a1"], worst: ["b1"] });
  });
  it("the level link carries the level key, not the text", () => {
    expect(out.drills.a1.active).toContain("level=a1");
    expect(out.drills[NO_LEVEL_KEY].active).toContain(`level=${NO_LEVEL_KEY}`);
  });
  it("is empty when every figure is 0", () => {
    const none = buildGroupComparison({ ...base, by: "level", earnedLines: [{ courseId: "c1", earnedInPeriodVnd: 0 }], cells: [cell("a1", 0, 0, 0)] });
    expect(none.rows).toEqual([]);
  });
});

describe("buildGroupComparison, negative earned revenue", () => {
  const lines = [
    { courseId: "c1", earnedInPeriodVnd: 10_000_000 },
    { courseId: "c3", earnedInPeriodVnd: -3_000_000 }, // a refund that reverses earlier revenue; no students this month
  ];
  const sum = (rows: { values: Record<string, number | null> }[]) => rows.reduce((t, r) => t + (r.values.earnedVnd ?? 0), 0);
  it("keeps a course with a negative figure, so the rows add up to the branch total and the worst mark is right", () => {
    const out = buildGroupComparison({ ...base, by: "course", earnedLines: lines, cells: [cell("c1", 2, 0, 0)] });
    expect(out.rows.map((r) => r.id).sort()).toEqual(["c1", "c3"]);
    expect(sum(out.rows)).toBe(7_000_000);
    expect(out.extremes.earnedVnd).toEqual({ best: ["c1"], worst: ["c3"] });
  });
  it("does the same by level", () => {
    const out = buildGroupComparison({ ...base, by: "level", earnedLines: lines, cells: [cell("a1", 2, 0, 0)] });
    expect(sum(out.rows)).toBe(7_000_000);
    expect(out.rows.map((r) => r.id).sort()).toEqual(["a1", "b1"]);
  });
  it("still leaves out a row whose four figures are all 0", () => {
    const out = buildGroupComparison({ ...base, by: "course", earnedLines: [{ courseId: "c1", earnedInPeriodVnd: 0 }], cells: [cell("c1", 0, 0, 0)] });
    expect(out.rows).toEqual([]);
  });
});

describe("extremesOf", () => {
  const rows = [
    { id: "a", name: "A", values: { x: 3 } },
    { id: "b", name: "B", values: { x: 3 } },
    { id: "c", name: "C", values: { x: 1 } },
    { id: "d", name: "D", values: { x: null } },
  ];
  it("marks ties, leaves null and unmarked rows out", () => {
    expect(extremesOf(rows, [{ key: "x", better: "higher" }])).toEqual({ x: { best: ["a", "b"], worst: ["c"] } });
    expect(extremesOf(rows, [{ key: "x", better: "lower" }], ["c"])).toEqual({ x: { best: [], worst: [] } });
  });
});
