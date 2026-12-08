import { describe, expect, it } from "vitest";
import { TemplateRenderError, placeholders, renderAtMaxLength, renderTemplate, strayBraces } from "./render";

describe("template placeholders", () => {
  it("lists parameters in order of first use, once", () => {
    expect(placeholders("{a_1} và {b} rồi {a_1}")).toEqual(["a_1", "b"]);
    expect(placeholders("Không có tham số")).toEqual([]);
  });

  it("finds braces that are not a placeholder", () => {
    expect(strayBraces("{ten_hoc_vien} {Ten} {ten")).toEqual(["{", "}", "{"]);
    expect(strayBraces("{ten_hoc_vien}")).toEqual([]);
  });
});

describe("renderTemplate", () => {
  it("fills every placeholder with its trimmed, NFC value", () => {
    const nfd = "Lê Thu Hà (Mẫu)".normalize("NFD");
    expect(renderTemplate("Học viên {ten_hoc_vien}, ngày {ngay}.", { ten_hoc_vien: ` ${nfd} `, ngay: "10/12/2026" })).toBe(
      "Học viên Lê Thu Hà (Mẫu), ngày 10/12/2026.",
    );
  });

  it("refuses a missing value, including names inherited from Object.prototype", () => {
    expect(() => renderTemplate("{ten_hoc_vien}", {})).toThrow(TemplateRenderError);
    expect(() => renderTemplate("{constructor}", {})).toThrow(/missing_param: constructor/);
    expect(() => renderTemplate("{to_string}", Object.create({ to_string: "x" }) as Record<string, string>)).toThrow(
      /missing_param/,
    );
  });

  it("collapses line breaks, tabs and control characters in a value to one space", () => {
    expect(renderTemplate("Học viên {ten_hoc_vien}.", { ten_hoc_vien: "Lê\nThu\r\n\tHà\u200b\u202e (Mẫu)\u0007" })).toBe(
      "Học viên Lê Thu Hà (Mẫu).",
    );
    expect(renderTemplate("{ngay}", { ngay: "10/12/2026\n" })).toBe("10/12/2026");
  });

  it("cuts a long name with an ellipsis at its maximum length", () => {
    const out = renderTemplate("{ten_lop}", { ten_lop: "Lớp tiếng Anh giao tiếp nâng cao buổi tối (Mẫu)" });
    expect([...out].length).toBeLessThanOrEqual(30);
    expect(out.startsWith("Lớp tiếng Anh giao tiếp")).toBe(true);
    expect(out.endsWith("…")).toBe(true);
  });

  it("refuses to cut a link, amount or date", () => {
    expect(() => renderTemplate("{lien_ket}", { lien_ket: `https://mau-a.example.com/l/${"x".repeat(200)}` })).toThrow(
      /value_too_long/,
    );
    expect(() => renderTemplate("{ngay}", { ngay: "Thứ Năm, 10/12/2026" })).toThrow(/value_too_long/);
  });

  it("renders the worst case with every parameter at its maximum", () => {
    expect(renderAtMaxLength("{gio} {ngay}")).toBe(`${"x".repeat(5)} ${"x".repeat(10)}`);
  });
});
