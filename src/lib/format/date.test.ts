import { describe, expect, it } from "vitest";
import { daysInclusive, formatDate, formatDateRange, formatDayMonth, formatTimeRange, formatDateTime, todayIn, toLocalInput, fromLocalInput } from "./date";

describe("date formatters", () => {
  it("formats calendar dates without time zone conversion", () => {
    expect(formatDate("2015-03-09")).toBe("09/03/2015");
    expect(formatDate("2026-01-05")).toBe("05/01/2026");
    expect(formatDate(null)).toBe("");
  });

  it("formats instants in the tenant time zone, 24-hour clock", () => {
    expect(formatDateTime(new Date("2026-12-07T11:05:00Z"), "Asia/Ho_Chi_Minh")).toBe("07/12/2026 18:05");
    expect(formatDateTime(new Date("2026-12-07T17:30:00Z"), "Asia/Ho_Chi_Minh")).toBe("08/12/2026 00:30");
  });

  it("shortens ranges within one year and keeps a single day as one date", () => {
    expect(formatDayMonth("2026-12-07")).toBe("07/12");
    expect(formatTimeRange("18:00", "19:30")).toBe("18:00–19:30");
    expect(formatDateRange("2026-09-02", "2026-09-02")).toBe("02/09/2026");
    expect(formatDateRange("2026-12-07", "2026-12-13")).toBe("07/12 – 13/12/2026");
    expect(formatDateRange("2026-12-30", "2027-01-02")).toBe("30/12/2026 – 02/01/2027");
  });

  it("reads today in the center's time zone, not UTC", () => {
    // 2026-12-31 18:00 UTC is already 1 January in Vietnam (UTC+7).
    const now = new Date("2026-12-31T18:00:00Z");
    expect(todayIn("Asia/Ho_Chi_Minh", now)).toBe("2027-01-01");
    expect(todayIn("UTC", now)).toBe("2026-12-31");
  });

  it("counts days with both ends included", () => {
    expect(daysInclusive("2026-01-01", "2026-01-01")).toBe(1);
    expect(daysInclusive("2026-02-14", "2026-02-22")).toBe(9);
    expect(daysInclusive("2028-02-28", "2028-03-01")).toBe(3);
  });
});

describe("datetime-local helpers", () => {
  it("round-trips an instant through the tenant time zone", () => {
    const at = new Date("2026-03-05T17:30:00.000Z");
    expect(toLocalInput(at, "Asia/Ho_Chi_Minh")).toBe("2026-03-06T00:30");
    expect(fromLocalInput("2026-03-06T00:30", "Asia/Ho_Chi_Minh")?.toISOString()).toBe(at.toISOString());
  });
  it("refuses a value that is not a date and time", () => {
    expect(fromLocalInput("", "Asia/Ho_Chi_Minh")).toBeNull();
    expect(fromLocalInput("2026-02-31T10:00", "Asia/Ho_Chi_Minh")).toBeNull();
  });
});
