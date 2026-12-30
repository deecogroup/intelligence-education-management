import { describe, expect, it } from "vitest";
import { barPercent, signedAxis, topPercent } from "./scale";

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

describe("signedAxis", () => {
  it("is the classic 0 to niceMax axis when nothing is negative", () => {
    expect(signedAxis([0, 12, 48])).toEqual({ lo: 0, hi: 50, ticks: [0, 10, 20, 30, 40, 50] });
    expect(signedAxis([])).toEqual({ lo: 0, hi: 1, ticks: [0, 0.2, 0.4, 0.6, 0.8, 1] });
  });
  it("runs below zero by whole round steps and keeps 0 as a tick", () => {
    const a = signedAxis([11, 14, -8, 18]);
    expect(a).toEqual({ lo: -10, hi: 20, ticks: [-10, 0, 10, 20] });
    const b = signedAxis([-3_000_000, 4_000_000]);
    expect(b.ticks).toContain(0);
    expect(b.lo).toBeLessThanOrEqual(-3_000_000);
    expect(b.hi).toBeGreaterThanOrEqual(4_000_000);
    const step = b.ticks[1] - b.ticks[0];
    expect([1, 2, 2.5, 5, 10]).toContain(step / 10 ** Math.floor(Math.log10(step)));
  });
  it("handles only negative values", () => {
    const a = signedAxis([-40, -10]);
    expect(a.hi).toBe(0);
    expect(a.ticks).toContain(0);
    expect(a.lo).toBeLessThanOrEqual(-40);
  });
  it("positions values from the top on a signed axis and clamps outside values", () => {
    expect(topPercent(20, 20, -10)).toBe(0);
    expect(topPercent(-10, 20, -10)).toBe(100);
    expect(topPercent(0, 20, -10)).toBe(66.7);
    expect(topPercent(-99, 20, -10)).toBe(100);
  });
});
