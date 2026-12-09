import { describe, expect, it } from "vitest";
import { contrastRatio, ensureContrast, hueOf, isHexColor, meetsAA, normalizeHex, readableOn, saturationOf } from "./contrast";

describe("contrast", () => {
  it("normalises hex colors", () => {
    expect(normalizeHex("#0F766E")).toBe("#0f766e");
    expect(() => normalizeHex("0f766e")).toThrow();
    expect(isHexColor("#abc")).toBe(false);
    expect(() => normalizeHex("red")).toThrow();
    expect(isHexColor("#12345")).toBe(false);
    expect(isHexColor("url(x)")).toBe(false);
  });

  it("matches known WCAG ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  it("picks readable text for light and dark backgrounds", () => {
    expect(readableOn("#fde68a")).toBe("#0f172a");
    expect(readableOn("#1d4ed8")).toBe("#ffffff");
  });

  it("darkens a light color until it reaches AA on white", () => {
    const fixed = ensureContrast("#fbbf24", "#ffffff");
    expect(meetsAA(fixed, "#ffffff")).toBe(true);
    expect(ensureContrast("#1d4ed8", "#ffffff")).toBe("#1d4ed8");
  });

  it("computes hue and saturation", () => {
    expect(hueOf("#ff0000")).toBe(0);
    expect(hueOf("#00ff00")).toBe(120);
    expect(hueOf("#0000ff")).toBe(240);
    expect(hueOf("#808080")).toBe(0);
    expect(saturationOf("#808080")).toBe(0);
    expect(saturationOf("#ff0000")).toBe(1);
    expect(saturationOf("#e8edfb")).toBeGreaterThan(0.5);
  });
});
