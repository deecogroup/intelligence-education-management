import { describe, expect, it } from "vitest";
import { exportFileName, monthHasEnded, parseStatementParams, previousMonth, statementTotal, versionedSchema } from "./form";

describe("commission statement months", () => {
  it("the default month is the previous one, across a year boundary", () => {
    expect(previousMonth("2026-12-09")).toBe("2026-11");
    expect(previousMonth("2027-01-01")).toBe("2026-12");
  });

  it("a month has ended once the local date is in a later month", () => {
    expect(monthHasEnded("2026-11", "2026-11-30")).toBe(false);
    expect(monthHasEnded("2026-11", "2026-12-01")).toBe(true);
    expect(monthHasEnded("2026-12", "2027-01-01")).toBe(true);
    expect(monthHasEnded("2026-12", "2026-12-31")).toBe(false);
  });

  it("the month boundary follows the tenant's time zone, not UTC", async () => {
    // 2026-11-30 17:30 UTC is already 1 December in Ho Chi Minh City (UTC+7).
    const { todayIn } = await import("@/lib/format/date");
    const at = new Date("2026-11-30T17:30:00Z");
    expect(monthHasEnded("2026-11", todayIn("Asia/Ho_Chi_Minh", at))).toBe(true);
    expect(monthHasEnded("2026-11", todayIn("UTC", at))).toBe(false);
  });

  it("parses the URL state leniently", () => {
    expect(parseStatementParams({ month: "2026-11", branch: "00000000-0000-4000-8000-0000000000A1" })).toEqual({
      month: "2026-11",
      monthProblem: false,
      branchId: "00000000-0000-4000-8000-0000000000a1",
    });
    expect(parseStatementParams({ month: "2026-13", branch: "x" })).toEqual({ month: undefined, monthProblem: true, branchId: null });
    expect(parseStatementParams({})).toEqual({ month: undefined, monthProblem: false, branchId: null });
  });
});

describe("statement total", () => {
  it("adds the tier bonus to the lines and may be negative", () => {
    expect(statementTotal(1_000_000, 200_000)).toBe(1_200_000);
    expect(statementTotal(-300_000, 0)).toBe(-300_000);
    expect(statementTotal(-300_000, 100_000)).toBe(-200_000);
  });
  it("refuses a sum beyond a safe integer", () => {
    expect(() => statementTotal(Number.MAX_SAFE_INTEGER, 1)).toThrow();
  });
});

describe("export file name", () => {
  it("is ASCII with the month and the first 8 characters of the id", () => {
    expect(exportFileName("2026-11", "ABCDEF12-3456-4000-8000-000000000001", "pdf")).toBe("hoa-hong-2026-11-abcdef12.pdf");
    expect(exportFileName("2026-11", "00000000-0000-4000-8000-000000000001", "xlsx")).toMatch(/^[\x20-\x7e]+$/);
  });
  it("never lets a malformed month or id into the header", () => {
    expect(exportFileName('2026-11"\r\nx', "zz\"..", "xlsx")).toBe("hoa-hong-0000-00-.xlsx");
  });
});

describe("version input", () => {
  it("needs a statement id and a positive integer version", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(versionedSchema.safeParse({ statementId: id, version: 2 }).success).toBe(true);
    expect(versionedSchema.safeParse({ statementId: id, version: 0 }).success).toBe(false);
    expect(versionedSchema.safeParse({ statementId: id, version: 1.5 }).success).toBe(false);
    expect(versionedSchema.safeParse({ statementId: id, version: 1, extra: 1 }).success).toBe(false);
  });
});
