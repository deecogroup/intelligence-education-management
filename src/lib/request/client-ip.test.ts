import { describe, expect, it, vi } from "vitest";
import { clientIpFromHeaders, normalizeIp, resetClientIpWarningForTests, warnOnceIfClientIpUnknown } from "./client-ip";

const h = (xff?: string) => new Headers(xff === undefined ? {} : { "x-forwarded-for": xff });

describe("clientIpFromHeaders", () => {
  it("returns null when no proxy is trusted, even if the client sends the header", () => {
    expect(clientIpFromHeaders(h("203.0.113.9"), 0)).toBeNull();
  });

  it("returns null without the header", () => {
    expect(clientIpFromHeaders(h(), 1)).toBeNull();
  });

  it("takes the entry written by the last trusted proxy, ignoring what the client forged", () => {
    expect(clientIpFromHeaders(h("203.0.113.9"), 1)).toBe("203.0.113.9");
    expect(clientIpFromHeaders(h("6.6.6.6, 203.0.113.9"), 1)).toBe("203.0.113.9");
    expect(clientIpFromHeaders(h("6.6.6.6, 203.0.113.9, 10.0.0.4"), 2)).toBe("203.0.113.9");
  });

  it("returns null when there are fewer entries than trusted proxies", () => {
    expect(clientIpFromHeaders(h("203.0.113.9"), 2)).toBeNull();
  });

  it("returns null for an entry that is not an IP address", () => {
    expect(clientIpFromHeaders(h("unknown"), 1)).toBeNull();
    expect(clientIpFromHeaders(h("0912345678"), 1)).toBeNull();
    expect(clientIpFromHeaders(h(""), 1)).toBeNull();
  });

  it("handles IPv6 and ports", () => {
    expect(clientIpFromHeaders(h("2001:DB8::1"), 1)).toBe("2001:db8::1");
    expect(clientIpFromHeaders(h("[2001:db8::1]:443"), 1)).toBe("2001:db8::1");
    expect(clientIpFromHeaders(h("203.0.113.9:51234"), 1)).toBe("203.0.113.9");
  });

  it("ignores invalid hop counts", () => {
    expect(clientIpFromHeaders(h("203.0.113.9"), -1)).toBeNull();
    expect(clientIpFromHeaders(h("203.0.113.9"), 1.5)).toBeNull();
  });
});

describe("normalizeIp", () => {
  it.each([
    ["fe80::1%eth0", "fe80::1"],
    ["FE80::1%25en0", "fe80::1"],
    ["[fe80::1%eth0]:443", "fe80::1"],
    ["fe80::1%0100123456", "fe80::1"],
  ])("strips the IPv6 zone id from %j", (v, expected) => {
    expect(normalizeIp(v)).toBe(expected);
    expect(clientIpFromHeaders(h(v), 1)).toBe(expected);
  });

  it.each(["1.2.3.4%eth0", "%eth0", "x".repeat(200)])("rejects %j", (v) => {
    expect(normalizeIp(v)).toBeNull();
  });

  it.each([null, undefined, "", "999.1.1.1", "1.2.3", "abc", "[nope]:80"])("rejects %j", (v) => {
    expect(normalizeIp(v)).toBeNull();
  });
});

describe("warnOnceIfClientIpUnknown", () => {
  it("warns once per process in production when no proxy is trusted", () => {
    resetClientIpWarningForTests();
    const log = vi.fn();
    expect(warnOnceIfClientIpUnknown({ NODE_ENV: "production", TRUSTED_PROXY_HOPS: 0 }, log)).toBe(true);
    expect(warnOnceIfClientIpUnknown({ NODE_ENV: "production", TRUSTED_PROXY_HOPS: 0 }, log)).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain("TRUSTED_PROXY_HOPS=0");
  });

  it("stays quiet with a trusted proxy or outside production", () => {
    resetClientIpWarningForTests();
    const log = vi.fn();
    expect(warnOnceIfClientIpUnknown({ NODE_ENV: "production", TRUSTED_PROXY_HOPS: 1 }, log)).toBe(false);
    expect(warnOnceIfClientIpUnknown({ NODE_ENV: "development", TRUSTED_PROXY_HOPS: 0 }, log)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
});
