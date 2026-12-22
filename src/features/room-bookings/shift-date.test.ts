import { describe, expect, it } from "vitest";
import { followStartDate } from "./shift-date";

describe("followStartDate", () => {
  it("keeps the gap between start and end", () => {
    expect(followStartDate("2026-03-10", "2026-03-12", "2026-03-11")).toBe("2026-03-13");
    expect(followStartDate("2026-03-10", "2026-03-08", "2026-03-11")).toBe("2026-03-09");
  });
  it("crosses month and year ends", () => {
    expect(followStartDate("2026-12-30", "2027-01-02", "2026-12-31")).toBe("2027-01-03");
  });
  it("leaves the end date alone while a date is incomplete", () => {
    expect(followStartDate("2026-03-10", "", "2026-03-11")).toBe("2026-03-11");
    expect(followStartDate("2026-03-10", "2026-03-1", "2026-03-11")).toBe("2026-03-11");
    expect(followStartDate("", "2026-03-12", "2026-03-11")).toBe("2026-03-11");
  });
});
