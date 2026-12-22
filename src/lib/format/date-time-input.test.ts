import { describe, expect, it } from "vitest";
import {
  formatDisplayDate,
  maskDateTyping,
  maskTimeTyping,
  normalizeTimeValue,
  parseDisplayDate,
  parseDisplayTime,
} from "./date-time-input";

describe("date input parsing", () => {
  it("parses dd/MM/yyyy into ISO", () => {
    expect(parseDisplayDate("04/01/2026")).toBe("2026-01-04");
    expect(parseDisplayDate("4/1/2026")).toBe("2026-01-04");
    expect(parseDisplayDate(" 31-12-2026 ")).toBe("2026-12-31");
    expect(parseDisplayDate("04012026")).toBe("2026-01-04");
  });
  it("rejects impossible or partial dates", () => {
    for (const bad of ["", "31/02/2026", "29/02/2027", "00/01/2026", "01/13/2026", "01/01/26", "2026-01-04", "ab/cd/efgh"]) {
      expect(parseDisplayDate(bad)).toBeNull();
    }
  });
  it("accepts 29 February in a leap year", () => {
    expect(parseDisplayDate("29/02/2028")).toBe("2028-02-29");
  });
  it("formats ISO and leaves other text alone", () => {
    expect(formatDisplayDate("2026-01-04")).toBe("04/01/2026");
    expect(formatDisplayDate("")).toBe("");
    expect(formatDisplayDate("04/0")).toBe("04/0");
  });
  it("inserts slashes while typing digits only", () => {
    expect(maskDateTyping("04", false)).toBe("04/");
    expect(maskDateTyping("040", false)).toBe("04/0");
    expect(maskDateTyping("0401", false)).toBe("04/01/");
    expect(maskDateTyping("04012026", false)).toBe("04/01/2026");
    expect(maskDateTyping("18//2028", false)).toBe("18//2028");
    expect(maskDateTyping("17//", false)).toBe("17/");
    expect(maskDateTyping("04", true)).toBe("04");
    expect(maskDateTyping("04/0", false)).toBe("04/0");
    expect(maskDateTyping("04/052", false)).toBe("04/05/2");
    expect(maskDateTyping("4/1/2026", false)).toBe("4/1/2026");
  });
});

describe("time input parsing", () => {
  it("parses 24-hour times", () => {
    expect(parseDisplayTime("18:30")).toBe("18:30");
    expect(parseDisplayTime("8:05")).toBe("08:05");
    expect(parseDisplayTime("1830")).toBe("18:30");
    expect(parseDisplayTime("830")).toBe("08:30");
    expect(parseDisplayTime("00:00")).toBe("00:00");
    expect(parseDisplayTime("23:59")).toBe("23:59");
  });
  it("rejects AM/PM, out of range and partial text", () => {
    for (const bad of ["", "24:00", "12:60", "6:30 PM", "6:30 CH", "18:3", "18", "abc"]) {
      expect(parseDisplayTime(bad)).toBeNull();
    }
  });
  it("drops seconds from server values", () => {
    expect(normalizeTimeValue("08:00:00")).toBe("08:00");
    expect(normalizeTimeValue("08:00")).toBe("08:00");
  });
  it("inserts a colon while typing digits only", () => {
    expect(maskTimeTyping("18", false)).toBe("18:");
    expect(maskTimeTyping("1830", false)).toBe("18:30");
    expect(maskTimeTyping("18", true)).toBe("18");
    expect(maskTimeTyping("830", false)).toBe("830");
  });
});

describe("typing a date with literal separators", () => {
  it("a typed slash after the automatic one does not double it", () => {
    let text = "";
    for (const ch of "17/02/2028") text = maskDateTyping(text + ch, false);
    expect(text).toBe("17/02/2028");
  });
});
