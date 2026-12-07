import { describe, expect, it } from "vitest";
import { formatVnPhone, isFakePhone, isVnMobile, maskPhone, normalizeVnPhone } from "./phone";

describe("normalizeVnPhone", () => {
  it.each([
    ["0912345678", "0912345678"],
    ["0912 345 678", "0912345678"],
    ["0912.345.678", "0912345678"],
    ["(091) 234-5678", "0912345678"],
    ["+84912345678", "0912345678"],
    ["+84 912 345 678", "0912345678"],
    ["+84 0912 345 678", "0912345678"],
    ["840912345678", "0912345678"],
    ["0084912345678", "0912345678"],
    ["84912345678", "0912345678"],
    ["912345678", "0912345678"],
    ["+1 202 555 0100", null],
    ["09123", null],
    ["09a2345678", null],
    ["", null],
  ])("%s → %s", (input, out) => {
    expect(normalizeVnPhone(input)).toBe(out);
  });
});

describe("isFakePhone", () => {
  it.each(["0100012345", "0100 012 345", "0100.012.345", "0100-012-345", "+84100012345", "+84 100 012 345", "0084100012345", "84100012345", "+84 0100 012 345", "100012345", " 0100 012 345 "])(
    "catches %s",
    (v) => expect(isFakePhone(v)).toBe(true),
  );

  it.each(["0912345678", "0381234567", "0281234567", "+84 912 345 678", "0101234567", "not a phone"])("lets %s through", (v) => {
    expect(isFakePhone(v)).toBe(false);
  });
});

describe("isVnMobile", () => {
  it("accepts mobile prefixes only, never the fake range", () => {
    for (const v of ["0312345678", "0512345678", "0712345678", "0812345678", "+84 912 345 678"]) expect(isVnMobile(v), v).toBe(true);
    for (const v of ["0100012345", "0281234567", "0612345678", "0412345678"]) expect(isVnMobile(v), v).toBe(false);
  });
});

describe("maskPhone", () => {
  it("keeps only the last three digits of the normalised number", () => {
    expect(maskPhone("0912345678")).toBe("*******678");
    expect(maskPhone("+84 912 345 678")).toBe("*******678");
    expect(maskPhone("0100 012 345")).toBe("*******345");
  });

  it("returns null for values that are not Vietnamese numbers", () => {
    for (const v of ["", "09123", "+1 202 555 0100", "not a phone"]) expect(maskPhone(v), v).toBeNull();
  });
});

describe("formatVnPhone", () => {
  it("shows a mobile number in 4-3-3 groups however it was typed", () => {
    expect(formatVnPhone("+84 100 000 009")).toBe("0100 000 009");
    expect(formatVnPhone("0100000009")).toBe("0100 000 009");
  });
  it("leaves anything else as typed", () => expect(formatVnPhone(" 12 ")).toBe("12"));
});
