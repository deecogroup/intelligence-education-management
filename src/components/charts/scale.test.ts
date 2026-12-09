import { describe, expect, it } from "vitest";
import { barPercent } from "./scale";

describe("barPercent", () => {
  it("is 0 for 0 and 100 for the maximum", () => {
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(10, 10)).toBe(100);
    expect(barPercent(5, 10)).toBe(50);
  });
  it("keeps a small non-zero value visible", () => {
    expect(barPercent(1, 1000)).toBe(2);
  });
  it("handles an all-zero chart", () => {
    expect(barPercent(0, 0)).toBe(0);
  });
});
