import { describe, expect, it } from "vitest";
import { addMonths, cashQuery, monthBounds, monthsBetween, parseCashParams, parsePresetMonths, presetOfRange } from "./cash-params";

const B = "3f0e8c1a-6b7d-4e2f-9a10-5c4d3b2a1f00";

describe("cash report params", () => {
  it("defaults to the current month and the five before it, across a year boundary", () => {
    expect(parseCashParams({}, "2026-02")).toMatchObject({ from: "2025-09", to: "2026-02", branchId: null, branchProblem: false });
  });
  it("takes listed months and a branch, and swaps a reversed range", () => {
    expect(parseCashParams({ from: "2026-03", to: "2026-01", branch: B.toUpperCase() }, "2026-05")).toEqual({ branchId: B, branchProblem: false, from: "2026-01", to: "2026-03", months: null });
  });
  it("falls back to the default for malformed, future or too old months", () => {
    for (const v of ["", "2026-13", "abc", "2026-06", "2020-01", "2026-3"]) expect(parseCashParams({ from: v, to: v }, "2026-05")).toMatchObject({ from: "2025-12", to: "2026-05" });
  });
  it("flags a malformed branch instead of widening silently", () => {
    expect(parseCashParams({ branch: "nope" }, "2026-03")).toMatchObject({ branchId: null, branchProblem: true });
  });
  it("adds months and lists a range, oldest first", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(monthsBetween("2025-11", "2026-02")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(monthsBetween("2026-02", "2026-02")).toEqual(["2026-02"]);
  });
  it("gives the date bounds of a range, including a February and a December", () => {
    expect(monthBounds("2026-02", "2026-02")).toEqual({ startDate: "2026-02-01", endExclusiveDate: "2026-03-01", endDate: "2026-02-28" });
    expect(monthBounds("2025-12", "2025-12")).toEqual({ startDate: "2025-12-01", endExclusiveDate: "2026-01-01", endDate: "2025-12-31" });
    expect(monthBounds("2024-02", "2024-02").endDate).toBe("2024-02-29");
  });
  it("builds the query", () => {
    expect(cashQuery({ branchId: B, from: "2026-01", to: "2026-02" })).toBe(`?branch=${B}&from=2026-01&to=2026-02`);
    expect(cashQuery({})).toBe("");
  });
});

describe("cash report params: range edges", () => {
  it("accepts the oldest listed month (24 months back) and refuses the one before it", () => {
    const oldest = addMonths("2026-05", -23);
    expect(parseCashParams({ from: oldest, to: "2026-05" }, "2026-05")).toMatchObject({ from: oldest, to: "2026-05" });
    expect(parseCashParams({ from: addMonths("2026-05", -24), to: "2026-05" }, "2026-05").from).toBe("2025-12");
  });
  it("repairs each end on its own and never returns a reversed range", () => {
    expect(parseCashParams({ from: "garbage", to: "2026-03" }, "2026-05")).toMatchObject({ from: "2025-12", to: "2026-03" });
    expect(parseCashParams({ from: "2026-04", to: "garbage" }, "2026-05")).toMatchObject({ from: "2026-04", to: "2026-05" });
    for (const [a, b] of [["2026-05", "2025-06"], ["2026-01", "2026-01"]]) {
      const p = parseCashParams({ from: a, to: b }, "2026-05");
      expect(p.from <= p.to).toBe(true);
    }
  });
  it("takes the first value of a repeated parameter", () => {
    expect(parseCashParams({ from: ["2026-02", "2026-04"], to: ["2026-03"] }, "2026-05")).toMatchObject({ from: "2026-02", to: "2026-03" });
  });
});

describe("cash report params: months presets (reports.md section 1a)", () => {
  it("resolves months=1|3|6|12 into a range ending with the current month, across a year boundary", () => {
    expect(parseCashParams({ months: "1" }, "2026-02")).toMatchObject({ from: "2026-02", to: "2026-02", months: 1 });
    expect(parseCashParams({ months: "3" }, "2026-02")).toMatchObject({ from: "2025-12", to: "2026-02", months: 3 });
    expect(parseCashParams({ months: "12" }, "2026-02")).toMatchObject({ from: "2025-03", to: "2026-02", months: 12 });
  });
  it("lets a valid months win over from and to, and ignores any other value", () => {
    expect(parseCashParams({ months: "3", from: "2026-01", to: "2026-01" }, "2026-05")).toMatchObject({ from: "2026-03", to: "2026-05", months: 3 });
    for (const v of ["", "0", "2", "24", "abc", "6.5"]) expect(parseCashParams({ months: v, from: "2026-01", to: "2026-03" }, "2026-05")).toMatchObject({ from: "2026-01", to: "2026-03", months: null });
    expect(parsePresetMonths(["6", "3"])).toBe(6);
  });
  it("defaults to six months with the 6 preset active; a custom range has none", () => {
    expect(parseCashParams({}, "2026-05")).toMatchObject({ from: "2025-12", to: "2026-05", months: 6 });
    expect(parseCashParams({ from: "2026-01", to: "2026-05" }, "2026-05")).toMatchObject({ months: null });
    expect(presetOfRange("2026-03", "2026-05", "2026-05")).toBe(3);
    expect(presetOfRange("2026-03", "2026-04", "2026-05")).toBeNull();
  });
});
