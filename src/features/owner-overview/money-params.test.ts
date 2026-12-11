import { describe, expect, it } from "vitest";
import { lastMonthOf, moneyMonths, moneyPickerMonths, moneyQuery, parseMoneyParams, sameMonthLastYearOf } from "./money-params";

const B = "3f1c2a52-7d54-4c3e-9a2b-0a1b2c3d4e5f";

describe("money params", () => {
  it("lists 13 months, oldest first, ending with the chosen month", () => {
    const m = moneyMonths("2026-12");
    expect(m).toHaveLength(13);
    expect(m[0]).toBe("2025-12");
    expect(m[12]).toBe("2026-12");
    expect(moneyMonths("2026-03")[0]).toBe("2025-03");
    expect(new Set(m).size).toBe(13);
  });

  it("names last month and the same month last year", () => {
    expect(lastMonthOf("2026-01")).toBe("2025-12");
    expect(sameMonthLastYearOf("2026-01")).toBe("2025-01");
  });

  it("offers the 12 months ending with the current one, newest first", () => {
    const p = moneyPickerMonths("2026-02");
    expect(p).toHaveLength(12);
    expect(p[0]).toBe("2026-02");
    expect(p[11]).toBe("2025-03");
  });

  it("defaults to the current month and falls back silently for anything else", () => {
    expect(parseMoneyParams({}, "2026-12")).toEqual({ branchId: null, branchProblem: false, month: "2026-12" });
    expect(parseMoneyParams({ month: "2026-05" }, "2026-12").month).toBe("2026-05");
    for (const bad of ["2026-13", "2025-01", "2027-01", "abc", "", "2026-5"]) expect(parseMoneyParams({ month: bad }, "2026-12").month).toBe("2026-12");
    expect(parseMoneyParams({ month: ["2026-05", "2026-06"] }, "2026-12").month).toBe("2026-05");
  });

  it("accepts a branch UUID (lower-cased) and flags a malformed one", () => {
    expect(parseMoneyParams({ branch: B.toUpperCase() }, "2026-12")).toMatchObject({ branchId: B, branchProblem: false });
    expect(parseMoneyParams({ branch: "nope" }, "2026-12")).toMatchObject({ branchId: null, branchProblem: true });
  });

  it("builds the query without empty parts", () => {
    expect(moneyQuery({})).toBe("");
    expect(moneyQuery({ branchId: B, month: "2026-05", hide: ["earned", "refund"] })).toBe(`?branch=${B}&month=2026-05&hide=earned%2Crefund`);
  });
});
