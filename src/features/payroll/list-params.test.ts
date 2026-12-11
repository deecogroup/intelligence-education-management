import { describe, expect, it } from "vitest";
import { monthRange, parsePayrollMonth, payrollMonthQuery } from "./list-params";

describe("parsePayrollMonth", () => {
  it("accepts a real month and trims it", () => {
    expect(parsePayrollMonth("2026-03")).toBe("2026-03");
    expect(parsePayrollMonth(" 2026-12 ")).toBe("2026-12");
  });
  it("takes the first of a repeated parameter", () => {
    expect(parsePayrollMonth(["2026-01", "2026-02"])).toBe("2026-01");
  });
  it.each(["", "2026-13", "2026-00", "2026-3", "2026-03-01", "26-03", "0000-05", "abc", "2026-03; drop table", "' or 1=1"])("ignores %j", (v) => {
    expect(parsePayrollMonth(v)).toBeNull();
  });
  it("ignores a missing parameter", () => {
    expect(parsePayrollMonth(undefined)).toBeNull();
    expect(parsePayrollMonth([])).toBeNull();
  });
});

describe("monthRange", () => {
  it("is half open over the month", () => {
    expect(monthRange("2026-03")).toEqual({ from: "2026-03-01", to: "2026-04-01" });
  });
  it("rolls over the year", () => {
    expect(monthRange("2026-12")).toEqual({ from: "2026-12-01", to: "2027-01-01" });
  });
});

describe("payrollMonthQuery", () => {
  it("builds the query", () => {
    expect(payrollMonthQuery("2026-03")).toBe("?month=2026-03");
    expect(payrollMonthQuery(null)).toBe("");
  });
});
