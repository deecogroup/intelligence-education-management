import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatVnd } from "./format";

describe("formatters", () => {
  it("formats calendar dates without time zone conversion", () => {
    expect(formatDate("2015-03-09")).toBe("09/03/2015");
    expect(formatDate(null)).toBe("");
  });

  it("formats instants in the tenant time zone, 24-hour clock", () => {
    expect(formatDateTime(new Date("2026-12-07T11:05:00Z"), "Asia/Ho_Chi_Minh")).toBe("07/12/2026 18:05");
    expect(formatDateTime(new Date("2026-12-07T17:30:00Z"), "Asia/Ho_Chi_Minh")).toBe("08/12/2026 00:30");
  });

  it("formats VND with dots and the đồng sign, no decimals", () => {
    expect(formatVnd(1500000)).toBe("1.500.000 ₫");
  });
});
