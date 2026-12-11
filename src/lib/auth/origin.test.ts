import { describe, expect, it } from "vitest";
import { isSameOriginRequest } from "./origin";

const h = (values: Record<string, string>) => new Headers(values);

describe("isSameOriginRequest (0004 §7)", () => {
  it("accepts the same host", () => {
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-a.yourapp.com" }))).toBe(true);
    expect(isSameOriginRequest(h({ host: "mau-a.localhost:3000", origin: "http://mau-a.localhost:3000", "sec-fetch-site": "same-origin" }))).toBe(true);
  });

  it("refuses another center's subdomain (same site, other origin)", () => {
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-b.yourapp.com" }))).toBe(false);
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", "sec-fetch-site": "same-site" }))).toBe(false);
  });

  it("refuses other sites, null and malformed origins", () => {
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://evil.example" }))).toBe(false);
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "null" }))).toBe(false);
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "mau-a.yourapp.com" }))).toBe(false);
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOriginRequest(h({ origin: "https://mau-a.yourapp.com" }))).toBe(false);
  });

  it("refuses a request without Origin (issue #255): browsers always send one on a mutating request", () => {
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com" }))).toBe(false);
    expect(isSameOriginRequest(h({}))).toBe(false);
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "" }))).toBe(false);
    // Sec-Fetch-Site alone never stands in for Origin, whatever it says.
    for (const site of ["same-origin", "none", "same-site", "cross-site"]) {
      expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", "sec-fetch-site": site })), site).toBe(false);
    }
    // Behind a trusted proxy too.
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", "x-forwarded-host": "mau-a.yourapp.com" }), 1)).toBe(false);
  });

  it("accepts a matching Origin with or without Sec-Fetch-Site (same-origin or none)", () => {
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-a.yourapp.com", "sec-fetch-site": "none" }))).toBe(true);
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-a.yourapp.com", "sec-fetch-site": "same-origin" }))).toBe(true);
    // A matching Origin does not outweigh a browser saying the page was on another site.
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-a.yourapp.com", "sec-fetch-site": "cross-site" }))).toBe(false);
  });

  it("ignores X-Forwarded-Host without a trusted proxy: Host decides", () => {
    const headers = h({ host: "mau-a.yourapp.com", origin: "https://mau-a.yourapp.com", "x-forwarded-host": "mau-b.yourapp.com" });
    expect(isSameOriginRequest(headers, 0)).toBe(true);
    // A forged X-Forwarded-Host never makes another center's Origin acceptable.
    expect(
      isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-b.yourapp.com", "x-forwarded-host": "mau-b.yourapp.com" }), 0),
    ).toBe(false);
  });

  it("behind a trusted proxy, the Origin must match both Host and X-Forwarded-Host (first entry)", () => {
    const same = { host: "mau-a.yourapp.com", origin: "https://mau-a.yourapp.com" };
    expect(isSameOriginRequest(h({ ...same, "x-forwarded-host": "mau-a.yourapp.com" }), 1)).toBe(true);
    expect(isSameOriginRequest(h({ ...same, "x-forwarded-host": "MAU-A.yourapp.com, internal:8080" }), 1)).toBe(true);
    expect(isSameOriginRequest(h(same), 1)).toBe(true);
    expect(isSameOriginRequest(h({ ...same, "x-forwarded-host": "mau-b.yourapp.com" }), 1)).toBe(false);
    expect(
      isSameOriginRequest(h({ host: "mau-a.yourapp.com", origin: "https://mau-b.yourapp.com", "x-forwarded-host": "mau-b.yourapp.com" }), 2),
    ).toBe(false);
  });
});
