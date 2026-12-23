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
  it("sends an enforced CSP with only frame-ancestors, object-src and base-uri (issue #573 part one)", () => {
    const csp = h["Content-Security-Policy"];
    expect(csp.split(";").map((d) => d.trim())).toEqual(["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'"]);
    for (const banned of ["script-src", "default-src", "style-src", "form-action"]) expect(csp).not.toContain(banned);
    expect(SECURITY_HEADERS.some((x) => x.key === "Content-Security-Policy-Report-Only")).toBe(false);
  });
  it("applies to every path through next.config.ts", async () => {
    const config = (await import("../../next.config")).default;
    const rules = await config.headers!();
    expect(rules).toEqual([{ source: "/:path*", headers: SECURITY_HEADERS }]);
  });
  it("sets each header once", () => {
    expect(new Set(SECURITY_HEADERS.map((x) => x.key)).size).toBe(SECURITY_HEADERS.length);
  });
});
