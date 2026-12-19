import { describe, expect, it } from "vitest";
import { lastMonthOf, OVERVIEW_TREND_MONTHS, overviewMonths, overviewPickerMonths, overviewQuery, parseOverviewParams, sameMonthLastYearOf } from "./params";
import * as money from "./money-params";

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";

describe("owner overview URL state (shared by the money and students sections)", () => {
  it("offers the current month and the 11 before it, and 13 months of data", () => {
    const picker = overviewPickerMonths("2026-12");
    expect(picker).toHaveLength(12);
    expect(picker[0]).toBe("2026-12");
    expect(picker[11]).toBe("2026-01");
    const months = overviewMonths("2026-11");
    expect(months).toHaveLength(OVERVIEW_TREND_MONTHS + 1);
    expect(months[0]).toBe("2025-11");
    expect(months[12]).toBe("2026-11");
    expect(lastMonthOf("2026-01")).toBe("2025-12");
    expect(sameMonthLastYearOf("2026-11")).toBe("2025-11");
  });

  it("falls back to the current month and drops a bad branch with a notice", () => {
    const p = parseOverviewParams({ branch: "nope", month: "2019-01" }, "2026-12");
    expect(p).toEqual({ branchId: null, branchProblem: true, month: "2026-12" });
    expect(parseOverviewParams({ branch: ID.toUpperCase(), month: "2026-03" }, "2026-12")).toEqual({ branchId: ID, branchProblem: false, month: "2026-03" });
  });

  it("builds the query without empty values", () => {
    expect(overviewQuery({})).toBe("");
    expect(overviewQuery({ branchId: ID, month: "2026-03", hide: ["left"] })).toBe(`?branch=${ID}&month=2026-03&hide=left`);
  });

  it("is what the money section re-exports, unchanged", () => {
    expect(money.parseMoneyParams).toBe(parseOverviewParams);
    expect(money.moneyQuery).toBe(overviewQuery);
    expect(money.moneyMonths("2026-11")).toEqual(overviewMonths("2026-11"));
    expect(money.MONEY_PAGE).toBe("/staff/overview/money");
  });
});
