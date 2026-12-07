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

  it("lets requests without Origin through (not a browser page)", () => {
    expect(isSameOriginRequest(h({ host: "mau-a.yourapp.com" }))).toBe(true);
  });
});
