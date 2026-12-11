import { describe, expect, it } from "vitest";
import { changeText, compactVnd, periodChange } from "./figures";

describe("figure helpers", () => {
  it("compacts VND to billion, million, thousand and unit, keeping the sign in the value", () => {
    expect(compactVnd(2_300_000_000)).toEqual({ unit: "billion", value: 2.3 });
    expect(compactVnd(12_500_000)).toEqual({ unit: "million", value: 12.5 });
    expect(compactVnd(7_000)).toEqual({ unit: "thousand", value: 7 });
    expect(compactVnd(950)).toEqual({ unit: "unit", value: 950 });
    expect(compactVnd(-12_500_000)).toEqual({ unit: "million", value: -12.5 });
  });
  it("never gives a percentage of zero and tells up, down, equal", () => {
    expect(periodChange(5, 0).percent).toBeNull();
    expect(changeText(periodChange(5, 0)).kind).toBe("previousZero");
    expect(changeText(periodChange(10, 10)).kind).toBe("none");
    expect(changeText(periodChange(150, 100))).toEqual({ kind: "up", change: 50, percent: 50 });
    expect(changeText(periodChange(50, 100))).toEqual({ kind: "down", change: 50, percent: 50 });
  });
});
