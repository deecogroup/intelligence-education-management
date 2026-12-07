import { describe, expect, it } from "vitest";
import { formatVnd, parseVnd } from "./money";

describe("parseVnd", () => {
  it.each([
    ["4500000", 4_500_000],
    ["4.500.000", 4_500_000],
    ["4,500,000 đ", 4_500_000],
    ["4 500 000 ₫", 4_500_000],
    ["4.500.000 VND", 4_500_000],
    ["4.500.000đ", 4_500_000],
    ["0", 0],
    ["950", 950],
  ])("reads %s", (input, expected) => expect(parseVnd(input)).toBe(expected));

  it.each(["", "abc", "4.500.000,50", "4,500.000", "45.00", "-500.000", "1.5 triệu", "12.34.567"])("refuses %s", (input) =>
    expect(parseVnd(input)).toBeNull(),
  );

  it("accepts whole numbers and refuses others", () => {
    expect(parseVnd(1_200_000)).toBe(1_200_000);
    expect(parseVnd(1.5)).toBeNull();
    expect(parseVnd(-1)).toBeNull();
  });
});

describe("formatVnd", () => {
  it("formats whole đồng and shows a dash when missing", () => {
    expect(formatVnd(1_500_000).replace(/\s/g, " ")).toBe("1.500.000 ₫");
    expect(formatVnd(null)).toBe("—");
  });
});
