import { describe, expect, it } from "vitest";
import { branchTotals, buildStudentReport, emptyFigures, figureChanges, previousRange, type StudentReportFigures } from "./model";

const branches = [
  { id: "b1", name: "Chi nhánh 1 (Mẫu)" },
  { id: "b2", name: "Chi nhánh 2 (Mẫu)" },
];

describe("buildStudentReport", () => {
  it("zero-fills every branch and month, and keeps no money", () => {
    const r = buildStudentReport({ from: "2026-01", to: "2026-03", branches, enrolments: [], leavers: [] });
    expect(r.months).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(r.rows).toHaveLength(6);
    expect(r.rows.every((x) => x.newCount + x.renewalCount + x.returningCount + x.leftCount === 0)).toBe(true);
    expect(Object.keys(r.total)).toEqual(["newCount", "renewalCount", "returningCount", "leftCount", "leftByReason"]);
    expect(Object.keys(r.total.leftByReason)).toEqual(["finished", "moved", "unhappy", "price", "schedule", "other", "none"]);
  });
  it("sums branches into the combined row and the range into the total", () => {
    const r = buildStudentReport({
      from: "2026-01",
      to: "2026-02",
      branches,
      enrolments: [
        { branchId: "b1", month: "2026-01", kind: "new", count: 3 },
        { branchId: "b2", month: "2026-01", kind: "new", count: 2 },
        { branchId: "b1", month: "2026-02", kind: "renewal", count: 4 },
        { branchId: "b2", month: "2026-02", kind: "returning", count: 1 },
      ],
      leavers: [
        { branchId: "b1", month: "2026-01", reason: "price", count: 2 },
        { branchId: "b1", month: "2026-01", reason: "none", count: 1 },
        { branchId: "b2", month: "2026-02", reason: "price", count: 1 },
      ],
    });
    expect(r.combined[0]).toMatchObject({ month: "2026-01", newCount: 5, leftCount: 3 });
    expect(r.combined[0].leftByReason).toMatchObject({ price: 2, none: 1, other: 0 });
    expect(r.combined[1]).toMatchObject({ month: "2026-02", renewalCount: 4, returningCount: 1, leftCount: 1 });
    expect(r.total).toMatchObject({ newCount: 5, renewalCount: 4, returningCount: 1, leftCount: 4 });
    expect(r.total.leftByReason.price).toBe(3);
    expect(r.rows.find((x) => x.branchId === "b2" && x.month === "2026-01")).toMatchObject({ newCount: 2 });
  });
  it("ignores a group for a branch or month that is not in the report", () => {
    const r = buildStudentReport({ from: "2026-01", to: "2026-01", branches, enrolments: [{ branchId: "zz", month: "2026-01", kind: "new", count: 9 }, { branchId: "b1", month: "2025-12", kind: "new", count: 9 }], leavers: [] });
    expect(r.total.newCount).toBe(0);
  });
});

describe("previousRange", () => {
  it("is the same number of months just before the range", () => {
    expect(previousRange("2026-05", "2026-05")).toEqual({ from: "2026-04", to: "2026-04" });
    expect(previousRange("2026-05", "2026-10")).toEqual({ from: "2025-11", to: "2026-04" });
    expect(previousRange("2024-11", "2026-10")).toEqual({ from: "2022-11", to: "2024-10" });
  });
  it("crosses a year boundary", () => {
    expect(previousRange("2026-01", "2026-02")).toEqual({ from: "2025-11", to: "2025-12" });
  });
});

describe("figureChanges", () => {
  const f = (n: number, r: number, ret: number, l: number): StudentReportFigures => ({ ...emptyFigures(), newCount: n, renewalCount: r, returningCount: ret, leftCount: l });
  it("gives the change and the rounded percentage, null when the previous figure is 0", () => {
    const c = figureChanges(f(9, 4, 0, 0), f(8, 8, 0, 3));
    expect(c.new).toEqual({ current: 9, previous: 8, change: 1, changePercent: 13 });
    expect(c.renewal).toMatchObject({ change: -4, changePercent: -50 });
    expect(c.returning).toMatchObject({ change: 0, changePercent: null });
    expect(c.left).toMatchObject({ change: -3, changePercent: -100 });
    expect(figureChanges(f(3, 0, 0, 0), f(0, 0, 0, 0)).new).toMatchObject({ change: 3, changePercent: null });
  });
});

describe("branchTotals", () => {
  it("sums each branch over the range in the report's branch order", () => {
    const r = buildStudentReport({
      from: "2026-01",
      to: "2026-02",
      branches,
      enrolments: [
        { branchId: "b1", month: "2026-01", kind: "new", count: 3 },
        { branchId: "b1", month: "2026-02", kind: "new", count: 1 },
        { branchId: "b2", month: "2026-02", kind: "renewal", count: 2 },
      ],
      leavers: [{ branchId: "b2", month: "2026-01", reason: "price", count: 2 }],
    });
    const t = branchTotals(r);
    expect(t.map((x) => x.branchId)).toEqual(["b1", "b2"]);
    expect(t[0]).toMatchObject({ newCount: 4, renewalCount: 0, leftCount: 0 });
    expect(t[1]).toMatchObject({ newCount: 0, renewalCount: 2, leftCount: 2 });
  });
});
