import { describe, expect, it } from "vitest";
import { vndInWords } from "./words";

describe("vndInWords", () => {
  it.each([
    [0, "không đồng"],
    [5, "năm đồng"],
    [10, "mười đồng"],
    [15, "mười lăm đồng"],
    [21, "hai mươi mốt đồng"],
    [24, "hai mươi bốn đồng"],
    [25, "hai mươi lăm đồng"],
    [101, "một trăm linh một đồng"],
    [105, "một trăm linh năm đồng"],
    [110, "một trăm mười đồng"],
    [115, "một trăm mười lăm đồng"],
    [1_000, "một nghìn đồng"],
    [2_050, "hai nghìn không trăm năm mươi đồng"],
    [1_005_000, "một triệu không trăm linh năm nghìn đồng"],
    [1_000_500, "một triệu năm trăm đồng"],
    [1_500_000, "một triệu năm trăm nghìn đồng"],
    [10_000_000, "mười triệu đồng"],
    [1_000_000_000, "một tỷ đồng"],
    [
      999_999_999_999,
      "chín trăm chín mươi chín tỷ chín trăm chín mươi chín triệu chín trăm chín mươi chín nghìn chín trăm chín mươi chín đồng",
    ],
  ])("%d -> %s", (n, words) => {
    expect(vndInWords(n)).toBe(words);
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, 1_000_000_000_000])("refuses %s", (n) => {
    expect(() => vndInWords(n)).toThrow(RangeError);
  });
});
