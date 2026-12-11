import { describe, expect, it } from "vitest";
import { dashboardPeriod, dashboardQuery, dashboardSchema, parseDashboardParams, pickerMonths } from "./params";

const ID = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";

describe("parseDashboardParams", () => {
  it("reads month, branch and salesUserId", () => {
    expect(parseDashboardParams({ month: "2026-11", branch: ID, salesUserId: ID })).toEqual({
      month: "2026-11",
      monthProblem: false,
      branchId: ID.toLowerCase(),
      salesUserId: ID.toLowerCase(),
      months: null,
    });
  });
  it("drops malformed values and reports the month", () => {
    expect(parseDashboardParams({ month: "2026-13", branch: "x", salesUserId: ["nope"] })).toEqual({ month: undefined, monthProblem: true, branchId: null, salesUserId: null, months: null });
    expect(parseDashboardParams({})).toEqual({ month: undefined, monthProblem: false, branchId: null, salesUserId: null, months: null });
  });
  it("builds a query and the month picker", () => {
    expect(dashboardQuery({})).toBe("");
    expect(dashboardQuery({ month: "2026-11", branchId: "b", salesUserId: "s" })).toBe("?month=2026-11&branch=b&salesUserId=s");
    expect(pickerMonths("2026-12", "2026-12")).toHaveLength(12);
    expect(pickerMonths("2026-12", "2020-01")).toContain("2020-01");
  });
  it("reads months only for the presets 1, 3, 6 and 12", () => {
    for (const n of [1, 3, 6, 12]) expect(parseDashboardParams({ months: String(n) }).months).toBe(n);
    for (const bad of ["0", "2", "7", "24", "x", ""]) expect(parseDashboardParams({ months: bad }).months).toBeNull();
    expect(parseDashboardParams({ months: ["3", "12"] }).months).toBe(3);
  });
  it("resolves months into from and to: default 6, ending with the current month or the given month", () => {
    expect(dashboardPeriod({ months: null, month: undefined }, "2026-12")).toEqual({ from: "2026-07", to: "2026-12", count: 6, active: 6 });
    expect(dashboardPeriod({ months: 1, month: undefined }, "2026-12")).toEqual({ from: "2026-12", to: "2026-12", count: 1, active: 1 });
    expect(dashboardPeriod({ months: 12, month: undefined }, "2026-03")).toEqual({ from: "2025-04", to: "2026-03", count: 12, active: 12 });
    // An old link with month=: six months ending then, and no preset marked (the range does not move).
    expect(dashboardPeriod({ months: null, month: "2025-03" }, "2026-12")).toEqual({ from: "2024-10", to: "2025-03", count: 6, active: null });
    expect(dashboardPeriod({ months: 3, month: "2025-03" }, "2026-12")).toEqual({ from: "2025-01", to: "2025-03", count: 3, active: null });
  });
  it("keeps months in the query", () => {
    expect(dashboardQuery({ month: "2026-11", months: 3 })).toBe("?month=2026-11&months=3");
  });
  it("the service schema is strict", () => {
    expect(dashboardSchema.safeParse({ month: "2026-11" }).success).toBe(true);
    expect(dashboardSchema.safeParse({ salesUserId: "x" }).success).toBe(false);
    expect(dashboardSchema.safeParse({ other: 1 }).success).toBe(false);
    expect(dashboardSchema.safeParse({ span: 12 }).success).toBe(true);
    expect(dashboardSchema.safeParse({ span: 25 }).success).toBe(false);
  });
});
