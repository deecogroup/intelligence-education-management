import { describe, expect, it } from "vitest";
import { parseTenantHost, RESERVED_SUBDOMAINS } from "./host";

const LOCAL = "localhost:3000";
const PROD = "yourapp.com";

describe("parseTenantHost", () => {
  it("returns the label for <slug>.localhost:<port> locally", () => {
    expect(parseTenantHost("mau-a.localhost:3000", LOCAL)).toEqual({ kind: "tenant", subdomain: "mau-a" });
  });

  it("returns the label for <slug>.<domain> in the cloud", () => {
    expect(parseTenantHost("mau-b.yourapp.com", PROD)).toEqual({ kind: "tenant", subdomain: "mau-b" });
  });

  it("treats the root domain itself as the apex", () => {
    expect(parseTenantHost("localhost:3000", LOCAL)).toEqual({ kind: "apex" });
    expect(parseTenantHost("yourapp.com", PROD)).toEqual({ kind: "apex" });
  });

  it("lowercases the host and the root domain, and ignores surrounding whitespace", () => {
    expect(parseTenantHost(" MAU-A.LocalHost:3000 ", LOCAL)).toEqual({ kind: "tenant", subdomain: "mau-a" });
    expect(parseTenantHost("mau-a.yourapp.com", "YourApp.COM")).toEqual({ kind: "tenant", subdomain: "mau-a" });
  });

  it("ignores a trailing dot on the host name", () => {
    expect(parseTenantHost("mau-a.yourapp.com.", PROD)).toEqual({ kind: "tenant", subdomain: "mau-a" });
  });

  describe("ports", () => {
    it("requires the root domain's port when it has one", () => {
      expect(parseTenantHost("mau-a.localhost:3001", LOCAL)).toEqual({ kind: "none", reason: "foreign" });
      expect(parseTenantHost("mau-a.localhost", LOCAL)).toEqual({ kind: "none", reason: "foreign" });
      expect(parseTenantHost("localhost", LOCAL)).toEqual({ kind: "none", reason: "foreign" });
    });

    it("ignores the host's port when the root domain has none", () => {
      expect(parseTenantHost("mau-a.yourapp.com:443", PROD)).toEqual({ kind: "tenant", subdomain: "mau-a" });
      expect(parseTenantHost("yourapp.com:8080", PROD)).toEqual({ kind: "apex" });
    });
  });

  it.each([...RESERVED_SUBDOMAINS])("never resolves the reserved name %s", (name) => {
    expect(parseTenantHost(`${name}.yourapp.com`, PROD)).toEqual({ kind: "none", reason: "reserved" });
    expect(parseTenantHost(`${name.toUpperCase()}.localhost:3000`, LOCAL)).toEqual({
      kind: "none",
      reason: "reserved",
    });
  });

  it("covers exactly www, app, admin, api and mail", () => {
    expect([...RESERVED_SUBDOMAINS].sort()).toEqual(["admin", "api", "app", "mail", "www"]);
  });

  it("rejects more than one label in front of the root domain", () => {
    expect(parseTenantHost("a.mau-a.yourapp.com", PROD)).toEqual({ kind: "none", reason: "multi-level" });
    expect(parseTenantHost("www.mau-a.localhost:3000", LOCAL)).toEqual({ kind: "none", reason: "multi-level" });
  });

  it.each([
    ["-mau.yourapp.com", "leading hyphen"],
    ["mau-.yourapp.com", "trailing hyphen"],
    ["mau_a.yourapp.com", "underscore"],
    [".yourapp.com", "empty label"],
    [`${"a".repeat(64)}.yourapp.com`, "64 characters"],
    ["xn--trng-tm.yourapp.com:abc", "non-numeric port"],
  ])("rejects an invalid label: %s (%s)", (host) => {
    expect(parseTenantHost(host, PROD).kind).toBe("none");
  });

  it("accepts a 63-character label", () => {
    const label = "a".repeat(63);
    expect(parseTenantHost(`${label}.yourapp.com`, PROD)).toEqual({ kind: "tenant", subdomain: label });
  });

  it("does not match other domains or look-alike suffixes", () => {
    expect(parseTenantHost("mau-a.example.com", PROD)).toEqual({ kind: "none", reason: "foreign" });
    expect(parseTenantHost("mau-a.notyourapp.com", PROD)).toEqual({ kind: "none", reason: "foreign" });
    expect(parseTenantHost("yourapp.com.evil.test", PROD)).toEqual({ kind: "none", reason: "foreign" });
  });

  it("treats IP addresses as foreign", () => {
    expect(parseTenantHost("127.0.0.1:3000", LOCAL)).toEqual({ kind: "none", reason: "foreign" });
    expect(parseTenantHost("10.0.0.5", PROD)).toEqual({ kind: "none", reason: "foreign" });
    expect(parseTenantHost("[::1]:3000", LOCAL)).toEqual({ kind: "none", reason: "foreign" });
  });

  it.each([null, undefined, "", "   "])("treats a missing host (%j) as not a center", (host) => {
    expect(parseTenantHost(host, PROD)).toEqual({ kind: "none", reason: "missing" });
  });
});

describe("the admin host (ADR 0027 §4)", () => {
  it("is not found unless the instance serves it", () => {
    expect(parseTenantHost("admin.example.com", "example.com")).toEqual({ kind: "none", reason: "reserved" });
    expect(parseTenantHost("admin.example.com", "example.com", { admin: true })).toEqual({ kind: "admin" });
    expect(parseTenantHost("ADMIN.localhost:3000.", "localhost:3000", { admin: true })).toEqual({ kind: "none", reason: "foreign" });
    expect(parseTenantHost("Admin.localhost:3000", "localhost:3000", { admin: true })).toEqual({ kind: "admin" });
  });

  it("changes nothing for the other names", () => {
    for (const host of ["www.example.com", "api.example.com", "a.admin.example.com", "admin.other.com"]) {
      expect(parseTenantHost(host, "example.com", { admin: true }).kind, host).toBe("none");
    }
    expect(parseTenantHost("mau-a.example.com", "example.com", { admin: true })).toEqual({ kind: "tenant", subdomain: "mau-a" });
  });
});
