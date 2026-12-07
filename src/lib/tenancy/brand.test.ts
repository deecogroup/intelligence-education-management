import { describe, expect, it } from "vitest";
import { safeBrandColor, safeLogoUrl } from "./brand";

describe("safeBrandColor", () => {
  it("accepts 3- and 6-digit hex colors", () => {
    expect(safeBrandColor("#1d4ed8")).toBe("#1d4ed8");
    expect(safeBrandColor("#ABC")).toBe("#ABC");
  });

  it.each([null, undefined, "", "red", "#12345", "#1d4ed8; background:url(x)", "expression(1)"])(
    "rejects %j",
    (value) => {
      expect(safeBrandColor(value)).toBeUndefined();
    },
  );
});

describe("safeLogoUrl", () => {
  it("accepts absolute http and https URLs", () => {
    expect(safeLogoUrl("https://cdn.example/logo.png")).toBe("https://cdn.example/logo.png");
    expect(safeLogoUrl("http://cdn.example/logo.png")).toBe("http://cdn.example/logo.png");
    expect(safeLogoUrl("HTTPS://CDN.example/a b.png")).toBe("https://cdn.example/a%20b.png");
  });

  it.each([
    null,
    undefined,
    "",
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:image/svg+xml,<svg onload=alert(1)>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "/relative/logo.png",
    "//cdn.example/logo.png",
    "not a url",
  ])("rejects %j", (value) => {
    expect(safeLogoUrl(value)).toBeUndefined();
  });
});
