import { describe, expect, it } from "vitest";
import { SECURITY_HEADERS } from "./security-headers";

describe("security headers (issue #187)", () => {
  const h = Object.fromEntries(SECURITY_HEADERS.map((x) => [x.key, x.value]));
  it("stops sniffing and framing, limits referrers and browser features, pins HTTPS", () => {
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Permissions-Policy"]).toContain("camera=()");
    expect(h["Strict-Transport-Security"]).toMatch(/^max-age=\d{7,}$/);
  });
  it("sets each header once", () => {
    expect(new Set(SECURITY_HEADERS.map((x) => x.key)).size).toBe(SECURITY_HEADERS.length);
  });
});
