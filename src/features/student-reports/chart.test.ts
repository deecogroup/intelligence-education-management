import { describe, expect, it } from "vitest";
import { balanceTile, branchRanking, courseRanking, flowTiles, reasonRanking, sharePercent, trendSeries } from "./chart";
import { buildStudentReport, emptyFigures, type StudentReportFigures } from "./model";

const fig = (p: Partial<StudentReportFigures>): StudentReportFigures => ({ ...emptyFigures(), ...p });

describe("trendSeries (similar magnitude, reports.md section 2)", () => {
  it("keeps both lines when the smaller peak is at least a fifth of the larger", () => {
    expect(trendSeries([fig({ newCount: 20, leftCount: 4 }), fig({ newCount: 10, leftCount: 2 })]).map((s) => s.kind)).toEqual(["new", "left"]);
  });
  it("drops a series below a fifth of the largest peak", () => {
    expect(trendSeries([fig({ newCount: 50, leftCount: 9 })]).map((s) => s.kind)).toEqual(["new"]);
    expect(trendSeries([fig({ newCount: 3, leftCount: 40 })]).map((s) => s.kind)).toEqual(["left"]);
  });
  it("has no line when nothing happened", () => {
    expect(trendSeries([fig({}), fig({})])).toEqual([]);
  });
});

describe("tiles", () => {
  const report = buildStudentReport({
    from: "2026-01",
    to: "2026-02",
    branches: [{ id: "b1", name: "A" }],
    enrolments: [
      { branchId: "b1", month: "2026-01", kind: "new", count: 4 },
      { branchId: "b1", month: "2026-02", kind: "new", count: 6 },
    ],
    leavers: [{ branchId: "b1", month: "2026-02", reason: "price", count: 2 }],
  });
  it("flow tiles carry the total, the change against the previous period and one value per month", () => {
    const [n, l] = flowTiles(report, fig({ newCount: 5, leftCount: 0 }));
    expect(n).toMatchObject({ value: 10, spark: [4, 6], change: { previous: 5, change: 5, percent: 100 } });
    expect(l).toMatchObject({ value: 2, spark: [0, 2], change: { previous: 0, percent: null } });
  });
  it("a balance tile compares the period end with the closing balance of the month before it", () => {
    const tile = balanceTile(
      [
        { month: "2025-12", studying: 100, paused: 3 },
        { month: "2026-01", studying: 104, paused: 2 },
        { month: "2026-02", studying: 110, paused: 5 },
      ],
      (p) => p.studying,
    );
    expect(tile).toMatchObject({ value: 110, spark: [104, 110], change: { previous: 100, change: 10, percent: 10 } });
  });
  it("a balance tile of nothing is zero", () => {
    expect(balanceTile([], (p) => p.studying)).toMatchObject({ value: 0, spark: [] });
  });
});

describe("rankings", () => {
  it("ranks reasons by count, ties in glossary order, nobody left out and shares of the leavers", () => {
    const total = fig({ leftCount: 7, leftByReason: { ...emptyFigures().leftByReason, price: 3, other: 3, none: 1 } });
    expect(reasonRanking(total)).toEqual([
      { key: "price", count: 3, percent: 43 },
      { key: "other", count: 3, percent: 43 },
      { key: "none", count: 1, percent: 14 },
    ]);
  });
  it("shares are null when nothing is counted", () => {
    expect(sharePercent(0, 0)).toBeNull();
    expect(reasonRanking(fig({}))).toEqual([]);
  });
  it("ranks courses, the first N and the rest as one row", () => {
    const r = courseRanking(
      [
        { courseId: "c1", name: "B", count: 5 },
        { courseId: "c2", name: "A", count: 5 },
        { courseId: "c3", name: "C", count: 2 },
        { courseId: "c4", name: "D", count: 1 },
      ],
      2,
    );
    expect(r.top.map((c) => c.courseId)).toEqual(["c2", "c1"]);
    expect(r.top[0].percent).toBe(38);
    expect(r.rest).toEqual({ count: 2, students: 3, percent: 23 });
    expect(courseRanking([], 5)).toEqual({ top: [], rest: null });
  });
  it("ranks branches by new enrolments then leavers", () => {
    const report = buildStudentReport({
      from: "2026-01",
      to: "2026-01",
      branches: [
        { id: "b1", name: "A" },
        { id: "b2", name: "B" },
      ],
      enrolments: [
        { branchId: "b1", month: "2026-01", kind: "new", count: 1 },
        { branchId: "b2", month: "2026-01", kind: "new", count: 3 },
      ],
      leavers: [],
    });
    expect(branchRanking(report).map((b) => [b.branchId, b.percent])).toEqual([
      ["b2", 75],
      ["b1", 25],
    ]);
  });
});
