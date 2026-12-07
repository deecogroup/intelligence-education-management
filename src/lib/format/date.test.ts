import { describe, expect, it } from "vitest";
import { daysInclusive, formatDate, formatDateRange, todayIn } from "./date";

describe("calendar date formatting", () => {
  it("shows dd/MM/yyyy with two-digit day and month", () => {
    expect(formatDate("2026-01-05")).toBe("05/01/2026");
    expect(() => formatDate("5/1/2026")).toThrow();
  });

  it("shortens ranges within one year and keeps a single day as one date", () => {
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
