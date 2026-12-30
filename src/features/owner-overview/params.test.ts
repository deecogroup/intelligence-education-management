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

describe("teaching list URL state (issue #158)", () => {
  const NOW = "2026-12";
  it("needs a known kind and takes the month from the picker only", async () => {
    const { parseTeachingListParams } = await import("./params");
    expect(parseTeachingListParams({}, NOW)).toMatchObject({ kind: null, problem: true });
    expect(parseTeachingListParams({ kind: "sessions", month: "2026-05" }, NOW)).toMatchObject({ kind: "sessions", month: "2026-05", problem: false });
    expect(parseTeachingListParams({ kind: "sessions", month: "2020-01" }, NOW)).toMatchObject({ month: NOW, problem: true });
    expect(parseTeachingListParams({ kind: "rooms" }, NOW)).toMatchObject({ kind: "rooms", month: NOW, problem: false });
  });
  it("takes report=late for sessions and a status for make-up credits only", async () => {
    const { parseTeachingListParams } = await import("./params");
    expect(parseTeachingListParams({ kind: "sessions", report: "late" }, NOW)).toMatchObject({ report: "late", problem: false });
    expect(parseTeachingListParams({ kind: "cancelled", report: "late" }, NOW)).toMatchObject({ report: null, problem: true });
    expect(parseTeachingListParams({ kind: "makeup", status: "expired" }, NOW)).toMatchObject({ status: "expired", problem: false });
    expect(parseTeachingListParams({ kind: "makeup" }, NOW)).toMatchObject({ status: null, problem: true });
    expect(parseTeachingListParams({ kind: "sessions", status: "expired" }, NOW)).toMatchObject({ status: null, problem: true });
  });
  it("takes the portal sign-in list with a page, a positive whole number, for that list only (#514)", async () => {
    const { parseTeachingListParams } = await import("./params");
    expect(parseTeachingListParams({ kind: "signins" }, NOW)).toMatchObject({ kind: "signins", page: 1, problem: false });
    expect(parseTeachingListParams({ kind: "signins", page: "3" }, NOW)).toMatchObject({ page: 3, problem: false });
    for (const page of ["0", "-1", "1.5", "abc", "02", "99999999"]) expect(parseTeachingListParams({ kind: "signins", page }, NOW), page).toMatchObject({ page: 1, problem: true });
    expect(parseTeachingListParams({ kind: "sessions", page: "2" }, NOW)).toMatchObject({ problem: true });
    expect(parseTeachingListParams({ kind: "signins", report: "late" }, NOW)).toMatchObject({ problem: true });
  });
  it("ignores a branch that is not a UUID with a notice", async () => {
    const { parseTeachingListParams } = await import("./params");
    expect(parseTeachingListParams({ kind: "sessions", branch: "x" }, NOW)).toMatchObject({ branchId: null, branchProblem: true, problem: false });
    expect(parseTeachingListParams({ kind: "sessions", branch: ID }, NOW)).toMatchObject({ branchId: ID });
  });
});
