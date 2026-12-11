import { describe, expect, it } from "vitest";
import { financeQuery, monthOf, parseFinanceParams, reportMonths } from "./params";

const B = "3f0e8c1a-6b7d-4e2f-9a10-5c4d3b2a1f00";

describe("finance report params", () => {
  it("lists 24 months newest first across a year boundary", () => {
    const m = reportMonths("2026-02");
    expect(m).toHaveLength(24);
    expect(m.slice(0, 3)).toEqual(["2026-02", "2026-01", "2025-12"]);
    expect(m.at(-1)).toBe("2024-03");
  });
  it("takes a listed month and a branch id", () => {
    expect(parseFinanceParams({ month: "2026-01", branch: B.toUpperCase() }, "2026-03")).toEqual({
      branchId: B,
      branchProblem: false,
      month: "2026-01",
    });
  });
  it("falls back to the current month for malformed, future or too old months", () => {
    for (const month of ["", "2026-13", "abc", "2026-04", "2020-01", "2026-3"])
      expect(parseFinanceParams({ month }, "2026-03").month).toBe("2026-03");
  });
  it("flags a malformed branch instead of widening silently", () => {
    expect(parseFinanceParams({ branch: "nope" }, "2026-03")).toMatchObject({ branchId: null, branchProblem: true });
  });
  it("builds the query and the month of a date", () => {
    expect(financeQuery({ branchId: B, month: "2026-01" })).toBe(`?branch=${B}&month=2026-01`);
    expect(financeQuery({})).toBe("");
    expect(monthOf("2026-12-09")).toBe("2026-12");
  });
});
