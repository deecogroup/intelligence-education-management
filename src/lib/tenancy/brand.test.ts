import { describe, expect, it } from "vitest";
import { safeBrandColor, safeLogoUrl } from "./brand";

describe("safeBrandColor", () => {
  it("accepts 6-digit hex colors (the database's rule), normalised to lower case", () => {
    expect(safeBrandColor("#1d4ed8")).toBe("#1d4ed8");
    expect(safeBrandColor(" #0F766E ")).toBe("#0f766e");
  });

  it.each([null, undefined, "", "red", "#ABC", "#12345", "#1d4ed8; background:url(x)", "expression(1)"])(
    "rejects %j",
    (value) => {
      expect(safeBrandColor(value)).toBeUndefined();
    },
  );
});

describe("safeLogoUrl", () => {
  it("accepts absolute https URLs, normalised", () => {
    expect(safeLogoUrl("https://cdn.example/logo.png")).toBe("https://cdn.example/logo.png");
    expect(safeLogoUrl(" HTTPS://CDN.example/a b.png ")).toBe("https://cdn.example/a%20b.png");
  });

  it("accepts same-origin paths", () => {
    expect(safeLogoUrl("/sample/logo.svg")).toBe("/sample/logo.svg");
    expect(safeLogoUrl("/logos/a b.png?v=2")).toBe("/logos/a%20b.png?v=2");
  });

  it.each([
    null,
    undefined,
    "",
    "   ",
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:image/svg+xml,<svg onload=alert(1)>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "http://cdn.example/logo.png",
    "relative/logo.png",
    "//cdn.example/logo.png",
    "/\\cdn.example/logo.png",
    "not a url",
  ])("rejects %j", (value) => {
    expect(safeLogoUrl(value)).toBeUndefined();
  });
});
