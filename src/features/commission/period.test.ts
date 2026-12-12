import { describe, expect, it } from "vitest";
import { chartMonthCount, commissionPeriod, parsePresetMonths } from "./period";

describe("commission period", () => {
  it("accepts only the presets", () => {
    expect([1, 3, 6, 12].map((n) => parsePresetMonths(String(n)))).toEqual([1, 3, 6, 12]);
    expect(parsePresetMonths("5")).toBeNull();
    expect(parsePresetMonths(undefined)).toBeNull();
    expect(parsePresetMonths(["3", "6"])).toBe(3);
  });
  it("resolves months into from and to, six by default", () => {
    expect(commissionPeriod({ months: null, month: undefined }, "2026-12")).toEqual({ from: "2026-07", to: "2026-12", count: 6, active: 6 });
    expect(commissionPeriod({ months: 3, month: "2026-02" }, "2026-12")).toEqual({ from: "2025-12", to: "2026-02", count: 3, active: null });
    expect(commissionPeriod({ months: 1, month: undefined }, "2026-12")).toMatchObject({ from: "2026-12", to: "2026-12", active: 1 });
  });
  it("draws at least six months", () => {
    expect([1, 3, 6, 12].map(chartMonthCount)).toEqual([6, 6, 6, 12]);
  });
});
