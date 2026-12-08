import { describe, expect, it } from "vitest";
import { roundVnd, type VndRoundingRule } from "./round";

const r = (unitVnd: VndRoundingRule["unitVnd"], mode: VndRoundingRule["mode"]): VndRoundingRule => ({ unitVnd, mode });

describe("roundVnd", () => {
  it("leaves exact results unchanged in every unit and mode", () => {
    for (const unit of [1, 100, 500, 1000] as const)
      for (const mode of ["nearest", "up", "down"] as const) expect(roundVnd(BigInt(3_000_000), BigInt(1), r(unit, mode))).toBe(3_000_000);
  });
  it("rounds to unit 1", () => {
    expect(roundVnd(BigInt(10), BigInt(3), r(1, "nearest"))).toBe(3);
    expect(roundVnd(BigInt(10), BigInt(3), r(1, "up"))).toBe(4);
    expect(roundVnd(BigInt(10), BigInt(3), r(1, "down"))).toBe(3);
    expect(roundVnd(BigInt(20), BigInt(3), r(1, "nearest"))).toBe(7);
  });
  it("rounds to a multiple of the unit", () => {
    // 10 000 000 / 3 = 3 333 333.33
    expect(roundVnd(BigInt(10_000_000), BigInt(3), r(1000, "nearest"))).toBe(3_333_000);
    expect(roundVnd(BigInt(10_000_000), BigInt(3), r(1000, "up"))).toBe(3_334_000);
    expect(roundVnd(BigInt(10_000_000), BigInt(3), r(1000, "down"))).toBe(3_333_000);
    expect(roundVnd(BigInt(10_000_000), BigInt(3), r(100, "nearest"))).toBe(3_333_300);
    expect(roundVnd(BigInt(10_000_000), BigInt(3), r(500, "nearest"))).toBe(3_333_500);
  });
  it("rounds exactly half up in nearest mode", () => {
    expect(roundVnd(BigInt(1), BigInt(2), r(1, "nearest"))).toBe(1);
    expect(roundVnd(BigInt(2500), BigInt(1), r(1000, "nearest"))).toBe(3000);
    expect(roundVnd(BigInt(2499), BigInt(1), r(1000, "nearest"))).toBe(2000);
    expect(roundVnd(BigInt(250), BigInt(1), r(500, "nearest"))).toBe(500);
    expect(roundVnd(BigInt(249), BigInt(1), r(500, "nearest"))).toBe(0);
  });
  it("is exact for a product above 2^53", () => {
    const n = BigInt(999_999_999_999) * BigInt(32_767);
    expect(n > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(roundVnd(n, BigInt(32_767), r(1, "nearest"))).toBe(999_999_999_999);
    expect(roundVnd(n - BigInt(1), BigInt(32_767), r(1, "up"))).toBe(999_999_999_999);
    expect(roundVnd(n - BigInt(1), BigInt(32_767), r(1, "down"))).toBe(999_999_999_998);
  });
  it("rejects bad input with RangeError", () => {
    expect(() => roundVnd(-BigInt(1), BigInt(1), r(1, "down"))).toThrow(RangeError);
    expect(() => roundVnd(BigInt(1), BigInt(0), r(1, "down"))).toThrow(RangeError);
    expect(() => roundVnd(BigInt(1), -BigInt(2), r(1, "down"))).toThrow(RangeError);
    expect(() => roundVnd(BigInt(2 ** 60), BigInt(1), r(1, "down"))).toThrow(RangeError);
  });
});
