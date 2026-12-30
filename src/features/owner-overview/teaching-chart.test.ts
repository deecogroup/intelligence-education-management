import { describe, expect, it } from "vitest";
import { teachingBranchGroups, teachingCards, teachingDrillHref, teachingListQuery, teachingMonthlyGroups, teachingSpark } from "./teaching-chart";
import { buildTeachingOverview } from "./teaching-model";
import { PARENTS_SERIES } from "./parents-series";
import { TEACHING_SERIES, TEACHING_TREND_SERIES } from "./teaching-series";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const branches = [
  { id: A, name: "A" },
  { id: B, name: "B" },
];

function overview(values: Record<string, { cap: number; places: number; cancelled?: number }>) {
  const months = ["2025-11", "2026-10", "2026-11"];
  return buildTeachingOverview({
    month: "2026-11",
    currentMonth: "2026-11",
    months: Array.from({ length: 13 }, (_, i) => (i === 0 ? "2025-11" : i === 11 ? "2026-10" : i === 12 ? "2026-11" : `x${i}`)),
    branches,
    teaching: {
      roomOpenHoursPerWeek: 42,
      teaching: { cells: months.flatMap((m) => branches.map((b) => ({ month: m, branchId: b.id, sessions: 1, placeSum: values[`${m}|${b.id}`]?.places ?? 0, capacitySum: values[`${m}|${b.id}`]?.cap ?? 0, cancelled: values[`${m}|${b.id}`]?.cancelled ?? 0, cancelledClosure: 0, substituted: 0, roomMinutesUsed: 0, rooms: 0, openDays: 0 }))) },
      care: { cells: [] },
    },
    parents: { portal: { cells: [], combined: [] }, consent: { cells: [], combined: [] }, zalo: null },
  });
}

describe("teaching cards", () => {
  const o = overview({ "2026-11|a0000000-0000-4000-8000-00000000000a": { cap: 10, places: 8, cancelled: 4 }, "2026-10|a0000000-0000-4000-8000-00000000000a": { cap: 10, places: 5, cancelled: 2 }, "2025-11|a0000000-0000-4000-8000-00000000000a": { cap: 10, places: 9, cancelled: 0 } });
  it("gives a rate's changes in points and a count's in percent, against last month and the same month last year", () => {
    const cards = teachingCards(o, TEACHING_SERIES, A);
    const fill = cards.find((c) => c.series.key === "fillRate")!;
    expect(fill.value).toBe(80);
    expect(fill.lastMonth).toEqual({ kind: "delta", unit: "points", diff: 30, previous: 50 });
    expect(fill.lastYear).toEqual({ kind: "delta", unit: "points", diff: -10, previous: 90 });
    expect(fill.provisional).toBe(true);
    const cancelled = cards.find((c) => c.series.key === "cancelled")!;
    expect(cancelled.lastMonth).toMatchObject({ kind: "percent", change: { current: 4, previous: 2 } });
    expect(cancelled.lastYear).toMatchObject({ kind: "percent", change: { current: 4, previous: 0 } });
  });
  it("has no change for a figure that does not exist", () => {
    const empty = teachingCards(o, TEACHING_SERIES, B).find((c) => c.series.key === "fillRate")!;
    expect(empty.value).toBeNull();
    expect(empty.lastMonth).toBeNull();
  });
  it("sparks the last 12 months with a missing figure as 0", () => {
    const s = teachingSpark(o, (f) => (f.capacitySum > 0 ? f.placeSum : null), A);
    expect(s).toHaveLength(12);
    expect(s.at(-1)).toBe(8);
    expect(s.at(-2)).toBe(5);
    expect(s.at(0)).toBe(0);
  });
});

describe("trend and branch groups", () => {
  const o = overview({ "2026-11|a0000000-0000-4000-8000-00000000000a": { cap: 4, places: 2, cancelled: 3 }, "2026-11|b0000000-0000-4000-8000-00000000000b": { cap: 4, places: 4, cancelled: 1 } });
  it("one group per trend month with the counts of each series of the trend", () => {
    const g = teachingMonthlyGroups(o, TEACHING_TREND_SERIES("sessions"), null);
    expect(g).toHaveLength(12);
    expect(g.at(-1)).toEqual({ key: "2026-11", values: { cancelled: 4, substituted: 0 } });
    expect(TEACHING_TREND_SERIES("makeup").map((s) => s.key)).toEqual(["makeupOutstanding", "makeupExpired"]);
  });
  it("one group per branch with the five rates for the chosen month", () => {
    const g = teachingBranchGroups(o);
    expect(g.map((x) => x.key)).toEqual([A, B]);
    expect(Object.keys(g[0].values)).toEqual(["fillRate", "roomUsage", "attendanceRate", "sameDayReports", "consentRate"]);
    expect(g[0].values.fillRate).toBe(50);
    expect(g[1].values.fillRate).toBe(100);
    expect(g[0].values.roomUsage).toBe(0);
  });
});

describe("drill hrefs", () => {
  it("opens the list for the month and branch, leaving the branch out when combined", () => {
    expect(teachingDrillHref("sessions", 80, "2026-11", A)).toBe(`/staff/overview/teaching/list?kind=sessions&month=2026-11&branch=${A}`);
    expect(teachingDrillHref("cancelled", 2, "2026-11", null)).toBe("/staff/overview/teaching/list?kind=cancelled&month=2026-11");
    expect(teachingDrillHref("late", 40, "2026-11", null)).toContain("kind=sessions&month=2026-11&report=late");
    expect(teachingDrillHref("makeupOutstanding", 3, "2026-11", A)).toContain("kind=makeup&month=2026-11&branch=" + A + "&status=outstanding");
    expect(teachingDrillHref("makeupExpired", 3, "2026-11", null)).toContain("status=expired");
    expect(teachingDrillHref("rooms", 3, "2026-11", null)).toContain("kind=rooms");
    expect(teachingDrillHref("consent", 70, "2026-11", A)).toBe(`/staff/reports/students/list?kind=active&month=2026-11&consent=missing&branch=${A}&from=2026-11&to=2026-11`);
  });
  it("gives no link for 0, a missing value and an unknown drill; portal sign-ins have none", () => {
    for (const d of ["sessions", "late", "cancelled", "substituted", "rooms", "makeupOutstanding", "makeupExpired", "consent"] as const) {
      expect(teachingDrillHref(d, 0, "2026-11", A)).toBeNull();
      expect(teachingDrillHref(d, null, "2026-11", A)).toBeNull();
    }
    expect(teachingDrillHref(null, 5, "2026-11", A)).toBeNull();
    expect(PARENTS_SERIES.find((s) => s.key === "portalSignIns")!.drill).toBe("signIns");
    expect(teachingDrillHref("signIns", 5, "2026-11", A)).toBe(`/staff/overview/teaching/list?kind=signins&month=2026-11&branch=${A}`);
    expect(teachingDrillHref("signIns", 0, "2026-11", A)).toBeNull();
    expect(teachingListQuery({ kind: "signins", month: "2026-11", branchId: null, page: 1 })).toBe("?kind=signins&month=2026-11");
    expect(teachingListQuery({ kind: "signins", month: "2026-11", branchId: null, page: 2 })).toBe("?kind=signins&month=2026-11&page=2");
  });
  it("the list query carries report only for sessions and status only for make-up credits", () => {
    expect(teachingListQuery({ kind: "cancelled", month: "2026-11", branchId: null, report: "late", status: "expired" })).toBe("?kind=cancelled&month=2026-11");
  });
});

describe("registries", () => {
  it("define direction per figure (defaults row 399)", () => {
    const worse = [...TEACHING_SERIES, ...PARENTS_SERIES].filter((s) => s.moreIsBetter === false).map((s) => s.key);
    expect(worse).toEqual(["cancelled", "substituted", "makeupOutstanding", "makeupExpired"]);
    expect(TEACHING_SERIES).toHaveLength(8);
  });
});
