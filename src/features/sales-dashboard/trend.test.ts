import { describe, expect, it } from "vitest";
import {
  branchBarHref,
  cardChanges,
  chartHasData,
  dashboardHref,
  monthlyFigures,
  personHref,
  sourceLeadsHref,
  stageLeadsHref,
  trendLegendHref,
  trendMonthHref,
  trendMonths,
  type TrendView,
} from "./trend";
import { TREND_SERIES, parseTrendHidden, seriesOf, toggleTrendHidden, visibleSeries } from "./series";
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
    },
    {
      month: "2026-03",
      branchId: B,
      salesUserId: "u1",
      newEnrolments: 1,
      renewalEnrolments: 1,
      newRevenueVnd: 3_000_000,
      renewalRevenueVnd: 2_000_000,
    },
    {
      month: "2026-03",
      branchId: B,
      salesUserId: "u2",
      newEnrolments: 1,
      renewalEnrolments: 0,
      newRevenueVnd: 4_000_000,
      renewalRevenueVnd: 0,
    },
    {
      month: "2026-03",
      branchId: "other",
      salesUserId: "u3",
      newEnrolments: 9,
      renewalEnrolments: 0,
      newRevenueVnd: 9_000_000,
      renewalRevenueVnd: 0,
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

describe("cardChanges and chartHasData", () => {
  const f = monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal");
  it("compares the chosen month with the month before", () => {
    const c = cardChanges(f, f[5]);
    expect(c.revenue).toMatchObject({
      current: 9_000_000,
      previous: 6_000_000,
      change: 3_000_000,
    });
    expect(c.newEnrolments.previous).toBe(2);
  });
  it("is empty only when nothing is above 0", () => {
    expect(chartHasData(seriesOf("revenue"), f)).toBe(true);
    expect(chartHasData(seriesOf("revenue"), monthlyFigures({ months: trendMonths("2026-03"), rows: [], targets: [] }, { branchId: B, salesUserId: null }, "new_only"))).toBe(false);
  });
});

describe("series registry", () => {
  it("has one revenue and one enrolment chart, each with a neutral patterned target", () => {
    for (const chart of ["revenue", "enrolments"] as const) {
      const s = seriesOf(chart);
      expect(s).toHaveLength(2);
      const target = s.find((x) => x.target)!;
      expect(target.color).toBe("chart-neutral");
      expect(target.pattern).not.toBe("solid");
    }
    expect(TREND_SERIES.filter((s) => !s.target).every((s) => !s.hideable)).toBe(true);
  });
  it("hides only targets", () => {
    expect(parseTrendHidden("revenue,revenueTarget,x")).toEqual(["revenueTarget"]);
    expect(toggleTrendHidden([], "revenue")).toBeNull();
    expect(toggleTrendHidden([], "enrolmentTarget")).toEqual(["enrolmentTarget"]);
    expect(toggleTrendHidden(["enrolmentTarget"], "enrolmentTarget")).toEqual([]);
    expect(visibleSeries(seriesOf("revenue"), ["revenueTarget"]).map((s) => s.key)).toEqual(["revenue"]);
  });
});

describe("hrefs", () => {
  const view: TrendView = {
    month: "2026-03",
    currentMonth: "2026-03",
    branchId: B,
    salesUserId: null,
    hide: ["revenueTarget"],
  };
  it("keeps month, branch, person and hide", () => {
    expect(
      dashboardHref({
        month: "2026-02",
        branchId: B,
        salesUserId: "u1",
        hide: ["revenueTarget", "enrolmentTarget"],
      }),
    ).toBe(`/staff/commission/dashboard?month=2026-02&branch=${B}&salesUserId=u1&hide=revenueTarget,enrolmentTarget`);
  });
  it("links a month bar only above 0 and not to the month shown", () => {
    expect(trendMonthHref("2026-02", 5, view)).toBe(`/staff/commission/dashboard?month=2026-02&branch=${B}&hide=revenueTarget`);
    expect(trendMonthHref("2026-02", 0, view)).toBeNull();
    expect(trendMonthHref("2026-03", 5, view)).toBeNull();
  });
  it("links branch and person bars only above 0", () => {
    expect(branchBarHref(B, 1, view)).toContain(`branch=${B}`);
    expect(branchBarHref(B, 0, view)).toBeNull();
    expect(personHref(B, "u1", 1, view)).toContain("salesUserId=u1");
    expect(personHref(B, "u1", 0, view)).toBeNull();
  });
  it("toggles a target in the legend and refuses an actual series", () => {
    expect(trendLegendHref(view, "revenueTarget")).toBe(`/staff/commission/dashboard?month=2026-03&branch=${B}`);
    expect(trendLegendHref(view, "enrolmentTarget")).toContain("hide=revenueTarget,enrolmentTarget");
    expect(trendLegendHref(view, "revenue")).toBeNull();
  });
  it("opens the lead list for a stage or a source, never for 0 or a source-less row", () => {
    expect(stageLeadsHref("trial", 2, { branchId: B, assigned: "me" })).toBe(`/staff/leads?view=list&branch=${B}&assigned=me&stage=trial`);
    expect(stageLeadsHref("trial", 0, { branchId: B, assigned: "me" })).toBeNull();
    expect(sourceLeadsHref("s1", 3, { branchId: B, assigned: null })).toBe(`/staff/leads?view=list&branch=${B}&source=s1`);
    expect(sourceLeadsHref(null, 3, { branchId: B, assigned: null })).toBeNull();
    expect(sourceLeadsHref("s1", 0, { branchId: B, assigned: null })).toBeNull();
  });
});
