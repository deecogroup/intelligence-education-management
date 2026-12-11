import { describe, expect, it } from "vitest";
import { shapeUsage, usageMonths } from "./summary";
import { usageSeries } from "./series";

const B1 = { id: "b1", code: "CS1", name: "Chi nhánh 1" };
const B2 = { id: "b2", code: "CS2", name: "Chi nhánh 2" };

describe("usageMonths", () => {
  it("lists 12 months up to the current one, oldest first, across a year change", () => {
    const m = usageMonths("2026-02");
    expect(m).toHaveLength(12);
    expect(m[0]).toBe("2025-03");
    expect(m[11]).toBe("2026-02");
  });
});

describe("shapeUsage", () => {
  const stored = [
    { month: "2026-12", branchId: "b1", count: 30 },
    { month: "2026-12", branchId: "b2", count: 12 },
    { month: "2026-11", branchId: "b1", count: 25 },
    { month: "2020-01", branchId: "b1", count: 99 },
    { month: "2026-12", branchId: "other-center", count: 7 },
  ];
  const s = shapeUsage({ currentMonth: "2026-12", branches: [B1, B2], stored, lastCalculatedAt: new Date("2026-12-10T18:15:00Z") });

  it("has one cell per month and branch; a missing row is 0", () => {
    expect(s.cells).toHaveLength(24);
    expect(s.cells.find((c) => c.month === "2026-11" && c.branchId === "b2")?.count).toBe(0);
    expect(s.cells.find((c) => c.month === "2026-12" && c.branchId === "b1")?.count).toBe(30);
  });
  it("ignores rows outside the 12 months and of unknown branches", () => {
    expect(s.cells.some((c) => c.count === 99 || c.count === 7)).toBe(false);
  });
  it("totals are the sum of the branches, so rows always add up", () => {
    expect(s.totals.at(-1)).toEqual({ month: "2026-12", count: 42 });
    expect(s.totals.at(-2)).toEqual({ month: "2026-11", count: 25 });
    for (const t of s.totals) expect(t.count).toBe(s.cells.filter((c) => c.month === t.month).reduce((n, c) => n + c.count, 0));
  });
  it("compares this month with the last", () => {
    expect(s.current).toEqual({ count: 42, previous: 25, change: 17, percent: 68 });
    expect(s.lastCalculatedAt).toBe("2026-12-10T18:15:00.000Z");
  });
  it("gives no percentage when last month was 0, and null when nothing was calculated", () => {
    const e = shapeUsage({ currentMonth: "2026-12", branches: [B1], stored: [{ month: "2026-12", branchId: "b1", count: 5 }], lastCalculatedAt: null });
    expect(e.current).toEqual({ count: 5, previous: 0, change: 5, percent: null });
    expect(e.lastCalculatedAt).toBeNull();
  });
  it("with no branches everything is empty and 0", () => {
    const e = shapeUsage({ currentMonth: "2026-12", branches: [], stored: [], lastCalculatedAt: null });
    expect(e.cells).toEqual([]);
    expect(e.current.count).toBe(0);
  });
});

describe("usageSeries", () => {
  it("gives each branch its own colour and pattern pair, so series differ without colour", () => {
    const branches = Array.from({ length: 12 }, (_, i) => ({ id: `b${i}`, code: `C${i}`, name: `CN ${i}` }));
    const patterns = usageSeries(branches.slice(0, 6)).map((s) => s.pattern);
    expect(new Set(patterns).size).toBe(6);
    const pairs = usageSeries(branches).map((s) => `${s.color}/${s.pattern}`);
    expect(new Set(pairs).size).toBe(12);
  });
});
