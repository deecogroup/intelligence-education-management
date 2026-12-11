import { describe, expect, it } from "vitest";
import {
  generatePortalLinkToken,
  hashPortalLinkToken,
  isPortalLinkTargetPath,
  isWellFormedPortalLinkToken,
  portalLinkUrl,
  portalOrigin,
  redactPortalLinkTokens,
} from "./link-contract";

describe("portal link contract (issue #79)", () => {
  it("tokens are 43 base64url characters; only their sha256 hex is stored", () => {
    const t = generatePortalLinkToken();
    expect(isWellFormedPortalLinkToken(t)).toBe(true);
    expect(hashPortalLinkToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(isWellFormedPortalLinkToken("short")).toBe(false);
    expect(isWellFormedPortalLinkToken(`${t}=`)).toBe(false);
  });

  it("accepts portal pages only (no open redirect, no dot segments)", () => {
    for (const ok of ["/portal", "/portal/", "/portal/learning", "/portal/learning/3f2a-1c4e", "/portal/consent?student=x&y=1", "/portal/learning/3f2a-1c4e?child=9b1d-77aa"]) {
      expect(isPortalLinkTargetPath(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      "/",
      "portal",
      "/portalx",
      "/staff",
      "/l/abc",
      "//evil.example",
      "/portal//evil.example",
      "/portal/../staff",
      "/portal/./x",
      "/portal/.hidden",
      "https://evil.example/portal",
      "/portal/a\\b",
      "/portal/x y",
      "/portal/%2e%2e",
      "/portal?next=%2F%2Fevil.example",
      `/portal/${"a".repeat(500)}`,
    ]) {
      expect(isPortalLinkTargetPath(bad), bad).toBe(false);
    }
    expect(isPortalLinkTargetPath(null)).toBe(false);
  });

  it("builds the origin and the link", () => {
    expect(portalOrigin("mau-a", "example.com")).toBe("https://mau-a.example.com");
    expect(portalOrigin("mau-a", "localhost:3000")).toBe("http://mau-a.localhost:3000");
    expect(portalLinkUrl("https://mau-a.example.com", "T".repeat(43))).toBe(`https://mau-a.example.com/l/${"T".repeat(43)}`);
  });

  it("redacts every token in a text before it is stored", () => {
    const t1 = generatePortalLinkToken();
    const t2 = generatePortalLinkToken();
    const text = `Xem: https://mau-a.example.com/l/${t1}\nLại: https://mau-a.example.com/l/${t2}`;
    const stored = redactPortalLinkTokens(text);
    expect(stored).toBe("Xem: https://mau-a.example.com/l/***\nLại: https://mau-a.example.com/l/***");
    expect(stored).not.toContain(t1);
    expect(redactPortalLinkTokens("Xem: https://mau-a.example.com/portal")).toBe("Xem: https://mau-a.example.com/portal");
  });
});
