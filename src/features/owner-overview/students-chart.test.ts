import { describe, expect, it } from "vitest";
import { overviewMonths } from "./params";
import { branchGroups, figureCards, figureChange, figureSpark, figuresOf, leadsHref, monthlyGroups, salesHref, studentsDrillHref, trendMonths } from "./students-chart";
import { buildStudentsOverview } from "./students-model";
import { STUDENTS_COMPARE_SERIES, STUDENTS_TILE_SERIES, STUDENTS_TREND_SERIES, parseStudentsHidden, studentsVisible } from "./students-series";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = overviewMonths("2026-11");
const row = (branchId: string, month: string, n: number, l: number) => ({ branchId, branchName: "", month, newCount: n, renewalCount: 0, returningCount: 0, leftCount: l, leftByReason: {} as never });
const o = buildStudentsOverview({
  month: "2026-11",
  currentMonth: "2026-12",
  months: MONTHS,
  branches: [{ id: A, name: "A" }, { id: B, name: "B" }],
  students: {
    report: { months: MONTHS, rows: MONTHS.flatMap((m, i) => [row(A, m, i, 1), row(B, m, 1, 0)]), combined: [], total: {} as never },
    activity: { cells: MONTHS.map((m) => ({ month: m, branchId: A, active: 10, stayLeavers: 0, staySumDays: 0 })), combined: MONTHS.map((m) => ({ month: m, active: 12 })) },
    renewals: [{ month: "2026-11", branchId: A, ended: 4, renewed: 2, lost: 1, open: 1 }, { month: "2026-10", branchId: A, ended: 4, renewed: 3, lost: 1, open: 0 }],
  },
  growth: { leads: [], sales: [] },
  earned: [],
});
const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";

describe("changes", () => {
  it("counts compare as a percent, a zero previous figure has no percent", () => {
    const c = figureChange("count", 12, 10);
    expect(c).toMatchObject({ kind: "percent", change: { change: 2, percent: 20 } });
    expect(figureChange("count", 5, 0)).toMatchObject({ kind: "percent", change: { previous: 0, percent: null } });
  });
  it("rates compare as points on their printed one-decimal values; no previous figure is said so", () => {
    expect(figureChange("percent", 64.1, 67.3)).toEqual({ kind: "delta", unit: "points", diff: -3.2, previous: 67.3 });
    expect(figureChange("months", 8.6, 8.4)).toEqual({ kind: "delta", unit: "months", diff: 0.2, previous: 8.4 });
    expect(figureChange("percent", 50, null)).toEqual({ kind: "delta", unit: "points", diff: 0, previous: null });
  });
  it("has no change for a figure that does not exist", () => {
    expect(figureChange("percent", null, 50)).toBeNull();
  });
});

describe("cards and series", () => {
  it("compares the chosen month with last month and the same month last year, and flags the provisional month", () => {
    const cards = figureCards(o, STUDENTS_TILE_SERIES, null);
    const n = cards.find((c) => c.series.key === "new")!;
    expect(n.value).toBe(13);
    expect(n.provisional).toBe(false);
    expect(n.lastMonth).toMatchObject({ kind: "percent", change: { previous: 12 } });
    expect(n.lastYear).toMatchObject({ kind: "percent", change: { previous: 1 } });
    const rate = cards.find((c) => c.series.key === "renewalRate")!;
    expect(rate.value).toBe(50);
    expect(rate.lastMonth).toEqual({ kind: "delta", unit: "points", diff: -25, previous: 75 });
    const dec = buildStudentsOverview({ month: "2026-12", currentMonth: "2026-12", months: overviewMonths("2026-12"), branches: [{ id: A, name: "A" }], students: { report: { months: [], rows: [], combined: [], total: {} as never }, activity: { cells: [], combined: [] }, renewals: [] }, growth: { leads: [], sales: [] }, earned: [] });
    expect(figureCards(dec, STUDENTS_TILE_SERIES, null)[0].provisional).toBe(true);
  });
  it("sparklines have 12 months for a scope and draw a missing figure as 0", () => {
    expect(figureSpark(o, (f) => f.newCount, null)).toHaveLength(12);
    expect(figureSpark(o, (f) => f.newCount, A).at(-1)).toBe(12);
    expect(figureSpark(o, () => null, null).every((v) => v === 0)).toBe(true);
  });
  it("the trend has the last 12 months; groups are per month and per branch", () => {
    expect(trendMonths(o)).toHaveLength(12);
    expect(trendMonths(o)[0]).toBe("2025-12");
    expect(monthlyGroups(o, STUDENTS_TREND_SERIES, null)).toHaveLength(12);
    expect(monthlyGroups(o, STUDENTS_TREND_SERIES, A).at(-1)!.values.new).toBe(12);
    expect(branchGroups(o, STUDENTS_COMPARE_SERIES).map((g) => [g.key, g.values.new])).toEqual([[A, 12], [B, 1]]);
    expect(figuresOf(o, "2026-11", B)?.newCount).toBe(1);
  });
  it("the three trend lines differ by line style and by marker", () => {
    expect(new Set(STUDENTS_TREND_SERIES.map((s) => s.line)).size).toBe(3);
    expect(new Set(STUDENTS_TREND_SERIES.map((s) => s.marker)).size).toBe(3);
  });
  it("hide= drops unknown values and never hides the last visible line", () => {
    expect(parseStudentsHidden("left,bogus")).toEqual(["left"]);
    expect(parseStudentsHidden("new,renewal,left")).toHaveLength(2);
    expect(parseStudentsHidden(undefined)).toEqual([]);
    expect(studentsVisible(STUDENTS_TREND_SERIES, ["left"]).map((s) => s.key)).toEqual(["new", "renewal"]);
  });
});

describe("drill-down links", () => {
  it("open the Students report list for the same month and branch", () => {
    expect(studentsDrillHref("active", 5, "2026-11", null)).toBe("/staff/reports/students/list?kind=active&month=2026-11&from=2026-11&to=2026-11");
    expect(studentsDrillHref("new", 5, "2026-11", A)).toBe(`/staff/reports/students/list?kind=new&month=2026-11&branch=${A}&from=2026-11&to=2026-11`);
    expect(studentsDrillHref("left", 2, "2026-11", null, "price")).toContain("kind=left&month=2026-11&reason=price");
  });
  it("the renewal rate opens the renewal list of courses that ended that month; revenue opens the earned report", () => {
    expect(studentsDrillHref("renewalRate", 50, "2026-11", A)).toBe(`/staff/renewals?branch=${A}&status=all&ended=2026-11`);
    expect(studentsDrillHref("earned", 2_000_000, "2026-11", null)).toContain("/staff/reports/earned-outstanding");
  });
  it("are null for zero and for a figure that does not exist", () => {
    expect(studentsDrillHref("new", 0, "2026-11", null)).toBeNull();
    expect(studentsDrillHref("renewalRate", null, "2026-11", null)).toBeNull();
    expect(studentsDrillHref(null, 5, "2026-11", null)).toBeNull();
    expect(leadsHref({ count: 0, month: "2026-11", branchId: null })).toBeNull();
    expect(salesHref("2026-11", A, 0)).toBeNull();
    expect(salesHref("2026-11", A, null)).toBeNull();
  });
  it("leads open the lead list of the month, by source; conversion adds the enrolled stage; no source is not a link", () => {
    expect(leadsHref({ count: 3, month: "2026-11", branchId: A, sourceId: ID })).toBe(`/staff/leads?view=list&branch=${A}&source=${ID}&created=2026-11`);
    expect(leadsHref({ count: 3, month: "2026-11", branchId: null, sourceId: ID, enrolledOnly: true })).toBe(`/staff/leads?view=list&source=${ID}&created=2026-11&stage=enrolled`);
    expect(leadsHref({ count: 3, month: "2026-11", branchId: null, noSource: true })).toBeNull();
  });
  it("sales against target opens that branch's sales dashboard for the month", () => {
    expect(salesHref("2026-11", A, 5)).toBe(`/staff/commission/dashboard?month=2026-11&months=1&branch=${A}`);
  });
});
