import { describe, expect, it } from "vitest";
import { dashboardQuery, dashboardSchema, parseDashboardParams, pickerMonths } from "./params";

const ID = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";

describe("parseDashboardParams", () => {
  it("reads month, branch and salesUserId", () => {
    expect(parseDashboardParams({ month: "2026-11", branch: ID, salesUserId: ID })).toEqual({
      month: "2026-11",
      monthProblem: false,
      branchId: ID.toLowerCase(),
      salesUserId: ID.toLowerCase(),
    });
  });
  it("drops malformed values and reports the month", () => {
    expect(parseDashboardParams({ month: "2026-13", branch: "x", salesUserId: ["nope"] })).toEqual({ month: undefined, monthProblem: true, branchId: null, salesUserId: null });
    expect(parseDashboardParams({})).toEqual({ month: undefined, monthProblem: false, branchId: null, salesUserId: null });
  });
  it("builds a query and the month picker", () => {
    expect(dashboardQuery({})).toBe("");
    expect(dashboardQuery({ month: "2026-11", branchId: "b", salesUserId: "s" })).toBe("?month=2026-11&branch=b&salesUserId=s");
    expect(pickerMonths("2026-12", "2026-12")).toHaveLength(12);
    expect(pickerMonths("2026-12", "2020-01")).toContain("2020-01");
  });
  it("the service schema is strict", () => {
    expect(dashboardSchema.safeParse({ month: "2026-11" }).success).toBe(true);
    expect(dashboardSchema.safeParse({ salesUserId: "x" }).success).toBe(false);
    expect(dashboardSchema.safeParse({ other: 1 }).success).toBe(false);
  });
});
