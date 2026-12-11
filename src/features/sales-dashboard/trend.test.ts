import { describe, expect, it } from "vitest";
import {
  branchBarHref,
  chartHasData,
  chartMonthCount,
  combineMonthly,
  dashboardHref,
  monthlyFigures,
  periodTotals,
  personHref,
  sourceLeadsHref,
  splitPeriod,
  stageLeadsHref,
  trendMonthHref,
  trendMonths,
  type TrendView,
} from "./trend";
import { TREND_SERIES } from "./series";
import type { SalesTrend } from "./types";

const B = "b1";
const trend: SalesTrend = {
  months: trendMonths("2026-03"),
  rows: [
    {
      month: "2026-02",
      branchId: B,
      salesUserId: "u1",
      newEnrolments: 2,
      renewalEnrolments: 1,
      newRevenueVnd: 5_000_000,
      renewalRevenueVnd: 1_000_000,
      commissionVnd: 100_000,
    },
    {
      month: "2026-03",
      branchId: B,
      salesUserId: "u1",
      newEnrolments: 1,
      renewalEnrolments: 1,
      newRevenueVnd: 3_000_000,
      renewalRevenueVnd: 2_000_000,
      commissionVnd: 100_000,
    },
    {
      month: "2026-03",
      branchId: B,
      salesUserId: "u2",
      newEnrolments: 1,
      renewalEnrolments: 0,
      newRevenueVnd: 4_000_000,
      renewalRevenueVnd: 0,
      commissionVnd: 100_000,
    },
    {
      month: "2026-03",
      branchId: "other",
      salesUserId: "u3",
      newEnrolments: 9,
      renewalEnrolments: 0,
      newRevenueVnd: 9_000_000,
      renewalRevenueVnd: 0,
      commissionVnd: 100_000,
    },
  ],
  targets: [
    {
      month: "2026-03",
      branchId: B,
      salesUserId: "u1",
      revenueTargetVnd: 6_000_000,
      enrolmentTarget: 3,
    },
    {
      month: "2026-03",
      branchId: B,
      salesUserId: "u2",
      revenueTargetVnd: 4_000_000,
      enrolmentTarget: null,
    },
    {
      month: "2026-01",
      branchId: B,
      salesUserId: null,
      revenueTargetVnd: 20_000_000,
      enrolmentTarget: 10,
    },
    {
      month: "2026-01",
      branchId: B,
      salesUserId: "u1",
      revenueTargetVnd: 1,
      enrolmentTarget: 1,
    },
  ],
};

describe("trendMonths", () => {
  it("lists six months ending at the chosen one, across a year end", () => {
    expect(trendMonths("2026-03")).toEqual(["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03"]);
  });
});

describe("monthlyFigures", () => {
  it("sums the branch, derives its target from the people and leaves months without a target as null", () => {
    const f = monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal");
    expect(f).toHaveLength(6);
    const mar = f[5];
    expect(mar).toMatchObject({
      revenueVnd: 9_000_000,
      revenueTargetVnd: 10_000_000,
      enrolments: 3,
      enrolmentTarget: 3,
      newEnrolments: 2,
      renewalEnrolments: 1,
    });
    expect(f[4]).toMatchObject({
      revenueVnd: 6_000_000,
      revenueTargetVnd: null,
      enrolmentTarget: null,
    });
    expect(f[0]).toMatchObject({ revenueVnd: 0, revenueTargetVnd: null });
  });
  it("prefers the branch's own target over the people's sum", () => {
    expect(monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal")[3]).toMatchObject({ revenueTargetVnd: 20_000_000, enrolmentTarget: 10 });
  });
  it("narrows to one person and never reads another branch", () => {
    const f = monthlyFigures(trend, { branchId: B, salesUserId: "u1" }, "new_only");
    expect(f[5]).toMatchObject({
      revenueVnd: 5_000_000,
      revenueTargetVnd: 6_000_000,
      enrolments: 1,
      enrolmentTarget: 3,
    });
    expect(f[3]).toMatchObject({ revenueTargetVnd: 1 });
  });
});

describe("period totals", () => {
  const f = monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal");
  it("splits the period from the one before it", () => {
    const { previous, current } = splitPeriod(f, 2);
    expect(current.map((m) => m.month)).toEqual(["2026-02", "2026-03"]);
    expect(previous.map((m) => m.month)).toEqual(["2025-12", "2026-01"]);
    expect(splitPeriod(f, 6).previous).toEqual([]);
    expect(splitPeriod(f, 1).current.map((m) => m.month)).toEqual(["2026-03"]);
  });
  it("adds a flow over the months and counts progress only in months that have a target", () => {
    const t = periodTotals(f);
    expect(t.revenueVnd).toBe(6_000_000 + 9_000_000);
    expect(t.commissionVnd).toBe(100_000 + 200_000);
    // Targets: January (branch row 20 million) and March (people's sum 10 million); February has none.
    expect(t.revenueTargetVnd).toBe(30_000_000);
    expect(t.revenueInTargetMonthsVnd).toBe(9_000_000);
    expect(t.enrolmentTarget).toBe(13);
  });
  it("has no target at all when no month has one (never a zero target)", () => {
    const t = periodTotals(monthlyFigures({ months: trendMonths("2026-03"), rows: [], targets: [] }, { branchId: B, salesUserId: null }, "new_only"));
    expect(t.revenueTargetVnd).toBeNull();
    expect(t.enrolmentTarget).toBeNull();
  });
  it("adds branches month by month; a target is null only when no branch has one", () => {
    const a = monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal");
    const other = monthlyFigures(trend, { branchId: "other", salesUserId: null }, "new_and_renewal");
    const both = combineMonthly([a, other]);
    expect(both[5]).toMatchObject({ revenueVnd: 18_000_000, revenueTargetVnd: 10_000_000, enrolments: 12, commissionVnd: 300_000 });
    expect(both[4].revenueTargetVnd).toBeNull();
    expect(combineMonthly([a])).toEqual(a);
    expect(combineMonthly([])).toEqual([]);
  });
  it("shows at least six months in the chart", () => {
    expect([1, 3, 6, 12].map(chartMonthCount)).toEqual([6, 6, 6, 12]);
  });
  it("is empty only when nothing is above 0", () => {
    expect(chartHasData(f)).toBe(true);
    expect(chartHasData(monthlyFigures({ months: trendMonths("2026-03"), rows: [], targets: [] }, { branchId: B, salesUserId: null }, "new_only"))).toBe(false);
  });
});

describe("series registry", () => {
  it("is all solid: columns for the figure, a dashed neutral line for the target", () => {
    expect(TREND_SERIES.filter((s) => s.pattern !== "solid")).toEqual([]);
    expect(TREND_SERIES.filter((s) => s.form === "columns")).toHaveLength(1);
    const target = TREND_SERIES.find((s) => s.form === "dashed-line")!;
    expect(target.key).toBe("revenueTarget");
    expect(target.color).toBe("chart-neutral");
  });
});

describe("hrefs", () => {
  const view: TrendView = { month: "2026-03", count: 6, currentMonth: "2026-03", branchId: B, salesUserId: null };
  it("keeps month, months, branch and person", () => {
    expect(dashboardHref({ month: "2026-02", months: 3, branchId: B, salesUserId: "u1" })).toBe(`/staff/commission/dashboard?month=2026-02&months=3&branch=${B}&salesUserId=u1`);
    expect(dashboardHref({ month: "2026-02" })).toBe("/staff/commission/dashboard?month=2026-02");
  });
  it("opens a month bar as that month alone, only above 0 and not for the single month already shown", () => {
    expect(trendMonthHref("2026-02", 5, view)).toBe(`/staff/commission/dashboard?month=2026-02&months=1&branch=${B}`);
    expect(trendMonthHref("2026-02", 0, view)).toBeNull();
    expect(trendMonthHref("2026-03", 5, view)).not.toBeNull();
    expect(trendMonthHref("2026-03", 5, { ...view, count: 1 })).toBeNull();
  });
  it("links branch and person bars only above 0, keeping the period", () => {
    expect(branchBarHref(B, 1, view)).toBe(`/staff/commission/dashboard?month=2026-03&months=6&branch=${B}`);
    expect(branchBarHref(B, 0, view)).toBeNull();
    expect(personHref(B, "u1", 1, view)).toContain("salesUserId=u1");
    expect(personHref(B, "u1", 0, view)).toBeNull();
  });
  it("opens the lead list for a stage or a source, never for 0 or a source-less row", () => {
    expect(stageLeadsHref("trial", 2, { branchId: B, assigned: "me" })).toBe(`/staff/leads?view=list&branch=${B}&assigned=me&stage=trial`);
    expect(stageLeadsHref("trial", 0, { branchId: B, assigned: "me" })).toBeNull();
    expect(sourceLeadsHref("s1", 3, { branchId: B, assigned: null })).toBe(`/staff/leads?view=list&branch=${B}&source=s1`);
    expect(sourceLeadsHref(null, 3, { branchId: B, assigned: null })).toBeNull();
    expect(sourceLeadsHref("s1", 0, { branchId: B, assigned: null })).toBeNull();
  });
});
