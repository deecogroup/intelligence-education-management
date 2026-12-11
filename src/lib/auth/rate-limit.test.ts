import { describe, expect, it } from "vitest";
import { ipRateLimitBucket, isRateLimited } from "./rate-limit";

const LIMITS = { maxFailuresPerIp: 5, maxFailuresPerEmail: 5, windowMs: 15 * 60 * 1000 };

describe("isRateLimited (0004 §4)", () => {
  it("allows up to five failures, refuses the sixth attempt", () => {
    expect(isRateLimited({ ip: 4, email: 4 }, LIMITS)).toBe(false);
    expect(isRateLimited({ ip: 5, email: 0 }, LIMITS)).toBe(true);
    expect(isRateLimited({ ip: 0, email: 5 }, LIMITS)).toBe(true);
  });

  it("limits per email when the IP is unknown (no trusted proxy)", () => {
    expect(isRateLimited({ ip: null, email: 4 }, LIMITS)).toBe(false);
    expect(isRateLimited({ ip: null, email: 5 }, LIMITS)).toBe(true);
  });

  it("uses separate limits for IP and email", () => {
    const officeIp = { ...LIMITS, maxFailuresPerIp: 20 };
    expect(isRateLimited({ ip: 10, email: 1 }, officeIp)).toBe(false);
    expect(isRateLimited({ ip: 20, email: 1 }, officeIp)).toBe(true);
  });
});

describe("ipRateLimitBucket", () => {
  it("keeps an IPv4 address on its own", () => {
    expect(ipRateLimitBucket("203.0.113.9")).toBe("203.0.113.9/32");
  });

  it("groups IPv6 addresses by their /64", () => {
    expect(ipRateLimitBucket("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(ipRateLimitBucket("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(ipRateLimitBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipRateLimitBucket("::1")).toBe("0:0:0:0::/64");
    expect(ipRateLimitBucket("2001:db8:1:2:3:4:192.0.2.1")).toBe("2001:db8:1:2::/64");
  });

  it("keeps IPv4-mapped IPv6 addresses on their own, not in one shared /64", () => {
    expect(ipRateLimitBucket("::ffff:203.0.113.9")).toBe("::ffff:203.0.113.9/128");
    expect(ipRateLimitBucket("::ffff:cb00:7109")).toBe("::ffff:203.0.113.9/128");
  });

  it("writes IPv4-mapped IPv6 addresses in one canonical form, whatever the spelling", () => {
    for (const spelling of [
      "::ffff:a00:1",
      "::FFFF:A00:1",
      "::ffff:10.0.0.1",
      "0:0:0:0:0:ffff:a00:1",
      "0000:0000:0000:0000:0000:ffff:0a00:0001",
      "0:0:0:0:0:FFFF:10.0.0.1",
    ]) {
      expect(ipRateLimitBucket(spelling)).toBe("::ffff:10.0.0.1/128");
    }
  });

  it("returns null for an unknown or malformed IP", () => {
    expect(ipRateLimitBucket(null)).toBeNull();
    expect(ipRateLimitBucket("not-an-ip")).toBeNull();
  });
});
