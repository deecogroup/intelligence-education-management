import { describe, expect, it } from "vitest";
import { canonicalDecimal, centsToText, checkMaxScore, checkScore, formatDecimal, parseDecimal, storedCents } from "./score";

describe("parseDecimal", () => {
  it("reads whole numbers, halves and quarters with either separator", () => {
    expect(parseDecimal("7")).toEqual({ ok: true, cents: 700, value: "7.00" });
    expect(parseDecimal("7,5")).toEqual({ ok: true, cents: 750, value: "7.50" });
    expect(parseDecimal(" 7.25 ")).toEqual({ ok: true, cents: 725, value: "7.25" });
    expect(parseDecimal("0")).toMatchObject({ ok: true, value: "0.00" });
    expect(parseDecimal("9999,99")).toMatchObject({ ok: true, value: "9999.99" });
  });
  it("is exact where floats are not", () => {
    // 0.1 + 0.2 style cases: 8.1 and 2.2 stay exact hundredths.
    expect(parseDecimal("8.1")).toMatchObject({ ok: true, cents: 810 });
    expect(parseDecimal("1.15")).toMatchObject({ ok: true, cents: 115 });
    expect(parseDecimal("4.35")).toMatchObject({ ok: true, cents: 435 });
  });
  it("refuses everything that is not a plain non-negative decimal", () => {
    expect(parseDecimal("")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDecimal("abc")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDecimal("1e3")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDecimal("1,000")).toMatchObject({ ok: false, reason: "decimals" });
    expect(parseDecimal("7.255")).toMatchObject({ ok: false, reason: "decimals" });
    expect(parseDecimal("-1")).toMatchObject({ ok: false, reason: "negative" });
    expect(parseDecimal("10000")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDecimal("7,")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDecimal(".5")).toMatchObject({ ok: false });
  });
});

describe("stored values", () => {
  it("round-trips numeric strings", () => {
    expect(storedCents("8.50")).toBe(850);
    expect(storedCents("10")).toBe(1000);
    expect(storedCents(null)).toBeNull();
    expect(canonicalDecimal("8.5")).toBe("8.50");
    expect(centsToText(5)).toBe("0.05");
  });
  it("shows no trailing zeros and a comma", () => {
    expect(formatDecimal("8.50")).toBe("8,5");
    expect(formatDecimal("10.00")).toBe("10");
    expect(formatDecimal("7.25")).toBe("7,25");
    expect(formatDecimal("0.05")).toBe("0,05");
    expect(formatDecimal(null)).toBe("");
  });
});

describe("checkScore", () => {
  it("accepts 0 up to the maximum, inclusive", () => {
    expect(checkScore("0", "10.00")).toEqual({ ok: true, value: "0.00" });
    expect(checkScore("10", "10.00")).toEqual({ ok: true, value: "10.00" });
    expect(checkScore("9,99", "10.00")).toEqual({ ok: true, value: "9.99" });
  });
  it("refuses a score above the scale, also by one hundredth", () => {
    expect(checkScore("10,01", "10.00")).toEqual({ ok: false, reason: "above" });
    expect(checkScore("11", "10")).toEqual({ ok: false, reason: "above" });
  });
  it("an empty text is no score", () => {
    expect(checkScore("  ", "10.00")).toEqual({ ok: true, value: null });
  });
  it("passes on the parse problem", () => {
    expect(checkScore("x", "10.00")).toEqual({ ok: false, reason: "invalid" });
    expect(checkScore("-1", "10.00")).toEqual({ ok: false, reason: "negative" });
  });
});

describe("checkMaxScore", () => {
  it("needs more than 0", () => {
    expect(checkMaxScore("0")).toEqual({ ok: false, reason: "zero" });
    expect(checkMaxScore("100")).toEqual({ ok: true, value: "100.00" });
  });
});
