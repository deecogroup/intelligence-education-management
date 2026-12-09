import { describe, expect, it } from "vitest";
import { addMonths, localMidnightUtc, monthDateBounds, monthOfDate, monthUtcBounds, parseMonth, ruleColumnsVisible } from "./form";
import { parseCommissionParams, pickerMonths } from "./params";
import { todayIn } from "@/lib/format/date";

const ZONE = "Asia/Ho_Chi_Minh";

describe("commission months", () => {
  it("parses YYYY-MM only", () => {
    expect(parseMonth("2026-12")).toBe("2026-12");
    expect(parseMonth(" 2026-01 ")).toBe("2026-01");
    for (const bad of ["2026-13", "2026-00", "2026-1", "2026-12-01", "26-12", "", "abcd-12", "1999-12", null, undefined, 202612]) expect(parseMonth(bad), String(bad)).toBeNull();
  });

  it("adds months across years and gives half-open date bounds", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(monthDateBounds("2026-12")).toEqual({ from: "2026-12-01", toExclusive: "2027-01-01" });
  });

  it("the default month follows the center's time zone at a month boundary", () => {
    // 2026-11-30 17:30 UTC is already 1 December at 00:30 in Ho Chi Minh City (UTC+7).
    const boundary = new Date("2026-11-30T17:30:00Z");
    expect(monthOfDate(todayIn(ZONE, boundary))).toBe("2026-12");
    expect(monthOfDate(todayIn("UTC", boundary))).toBe("2026-11");
    // One minute earlier it is still 30 November there.
    expect(monthOfDate(todayIn(ZONE, new Date("2026-11-30T16:59:00Z")))).toBe("2026-11");
  });

  it("the UTC bounds of a month are local midnights", () => {
    expect(localMidnightUtc("2026-12-01", ZONE).toISOString()).toBe("2026-11-30T17:00:00.000Z");
    expect(monthUtcBounds("2026-12", ZONE)).toEqual({ from: "2026-11-30T17:00:00.000Z", to: "2026-12-31T17:00:00.000Z" });
    expect(monthUtcBounds("2026-12", "UTC")).toEqual({ from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" });
    // A zone with daylight saving: New York is UTC-5 in January and UTC-4 in July.
    expect(localMidnightUtc("2026-01-01", "America/New_York").toISOString()).toBe("2026-01-01T05:00:00.000Z");
    expect(localMidnightUtc("2026-07-01", "America/New_York").toISOString()).toBe("2026-07-01T04:00:00.000Z");
  });
});

describe("rule columns for sales (defaults rows 36, 160)", () => {
  it("are hidden from sales unless the center shows them the rules", () => {
    expect(ruleColumnsVisible("sales", false)).toBe(false);
    expect(ruleColumnsVisible("sales", true)).toBe(true);
    for (const role of ["owner", "branch_manager", "accountant"]) expect(ruleColumnsVisible(role, false)).toBe(true);
  });
});

describe("commission URL state", () => {
  it("drops what is not a month or an id and says so", () => {
    expect(parseCommissionParams({ month: "2026-12", branch: "x", salesUserId: "y" })).toEqual({ month: "2026-12", monthProblem: false, branchId: null, salesUserId: null });
    expect(parseCommissionParams({ month: "zzz" })).toMatchObject({ month: undefined, monthProblem: true });
    expect(parseCommissionParams({})).toMatchObject({ month: undefined, monthProblem: false });
    const id = "0b9f3a52-6f58-4c47-9d6b-2d7f0a6a6f11";
    expect(parseCommissionParams({ salesUserId: id.toUpperCase(), branch: [id] })).toMatchObject({ salesUserId: id, branchId: id });
  });

  it("offers twelve months, plus an older chosen one", () => {
    const list = pickerMonths("2026-12", "2026-12");
    expect(list).toHaveLength(12);
    expect(list[0]).toBe("2026-12");
    expect(list[11]).toBe("2026-01");
    expect(pickerMonths("2026-12", "2024-05")).toContain("2024-05");
  });
});
