import { describe, expect, it } from "vitest";
import { isRateLimited } from "./rate-limit";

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
