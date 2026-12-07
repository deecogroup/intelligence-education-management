import { describe, expect, it } from "vitest";
import { normalizeHeader } from "./normalize";

describe("normalizeHeader", () => {
  it("removes Vietnamese accents, đ, case and punctuation", () => {
    expect(normalizeHeader("  Họ và TÊN ")).toBe("ho va ten");
    expect(normalizeHeader("SĐT phụ huynh")).toBe("sdt phu huynh");
    expect(normalizeHeader("Địa chỉ/Đường")).toBe("dia chi duong");
    expect(normalizeHeader("Ngày_sinh (dd/mm)")).toBe("ngay sinh dd mm");
  });

  it("treats precomposed and decomposed text the same", () => {
    expect(normalizeHeader("Trường")).toBe(normalizeHeader("Trường"));
  });
});
