import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";
import { signedOutIpKey } from "./rate-limit";
import { admitSignedOutRequest, type SignedOutIpLimits } from "./signed-out-limit";

const KEY = "test-only-hmac-key-0123456789abcdef";
const LIMITS: SignedOutIpLimits = {
  enabled: true,
  endpoints: {
    staff_sign_in: { max: 60, windowMinutes: 15 },
    portal_code_request: { max: 30, windowMinutes: 15 },
    portal_code_check: { max: 60, windowMinutes: 15 },
    portal_link: { max: 60, windowMinutes: 15 },
    password_reset_request: { max: 20, windowMinutes: 60 },
  },
};
/** A database that fails the test when used: proves no query is made. */
const noDb = new Proxy({}, { get: () => () => Promise.reject(new Error("the database must not be used")) }) as never;

describe("signedOutIpKey (#361)", () => {
  it("is 32 bytes and stable", () => {
    const k = signedOutIpKey("203.0.113.9/32", KEY);
    expect(k).toHaveLength(32);
    expect(signedOutIpKey("203.0.113.9/32", KEY).equals(k)).toBe(true);
  });

  it("differs per bucket and per key", () => {
    const k = signedOutIpKey("203.0.113.9/32", KEY);
    expect(signedOutIpKey("203.0.113.10/32", KEY).equals(k)).toBe(false);
    expect(signedOutIpKey("203.0.113.9/32", KEY + "x").equals(k)).toBe(false);
  });

  it("does not contain the address", () => {
    expect(signedOutIpKey("203.0.113.9/32", KEY).toString("latin1")).not.toContain("203.0.113.9");
  });
});

describe("signed-out limit settings (#361)", () => {
  it("defaults to on with the documented maximums and windows", () => {
    const e = parseEnv({});
    expect(e.SIGNED_OUT_IP_LIMITS).toBe("on");
    expect(e.SIGNED_OUT_IP_MAX_STAFF_SIGN_IN).toBe(60);
    expect(e.SIGNED_OUT_IP_MAX_PORTAL_CODE_REQUEST).toBe(30);
    expect(e.SIGNED_OUT_IP_MAX_PORTAL_CODE_CHECK).toBe(60);
    expect(e.SIGNED_OUT_IP_MAX_PORTAL_LINK).toBe(60);
    expect(e.SIGNED_OUT_IP_MAX_PASSWORD_RESET_REQUEST).toBe(20);
    expect(e.SIGNED_OUT_IP_WINDOW_MINUTES_STAFF_SIGN_IN).toBe(15);
    expect(e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_CODE_REQUEST).toBe(15);
    expect(e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_CODE_CHECK).toBe(15);
    expect(e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_LINK).toBe(15);
    expect(e.SIGNED_OUT_IP_WINDOW_MINUTES_PASSWORD_RESET_REQUEST).toBe(60);
  });

  it("reads overrides and accepts off", () => {
    const e = parseEnv({
      SIGNED_OUT_IP_LIMITS: "off",
      SIGNED_OUT_IP_MAX_PORTAL_LINK: "100000",
      SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_LINK: "1440",
    });
    expect(e.SIGNED_OUT_IP_LIMITS).toBe("off");
    expect(e.SIGNED_OUT_IP_MAX_PORTAL_LINK).toBe(100000);
    expect(e.SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_LINK).toBe(1440);
  });

  it("refuses values outside the database's bounds", () => {
    expect(() => parseEnv({ SIGNED_OUT_IP_LIMITS: "yes" })).toThrow();
    expect(() => parseEnv({ SIGNED_OUT_IP_MAX_STAFF_SIGN_IN: "0" })).toThrow();
    expect(() => parseEnv({ SIGNED_OUT_IP_MAX_STAFF_SIGN_IN: "100001" })).toThrow();
    expect(() => parseEnv({ SIGNED_OUT_IP_MAX_STAFF_SIGN_IN: "1000000" })).toThrow();
    expect(() => parseEnv({ SIGNED_OUT_IP_WINDOW_MINUTES_STAFF_SIGN_IN: "1441" })).toThrow();
    expect(() => parseEnv({ SIGNED_OUT_IP_WINDOW_MINUTES_STAFF_SIGN_IN: "0" })).toThrow();
    expect(() => parseEnv({ SIGNED_OUT_IP_MAX_PORTAL_LINK: "ten" })).toThrow();
  });
});

describe("admitSignedOutRequest (#361)", () => {
  it("goes on without a query when the limits are off", async () => {
    expect(
      await admitSignedOutRequest(
        { tenantId: "t", endpoint: "staff_sign_in", ip: "203.0.113.9" },
        { db: noDb, limits: { ...LIMITS, enabled: false }, hmacKey: KEY },
      ),
    ).toBe(true);
  });

  it("goes on without a query when the IP is unknown or not an address", async () => {
    for (const ip of [null, "not-an-ip"]) {
      expect(
        await admitSignedOutRequest({ tenantId: "t", endpoint: "portal_link", ip }, { db: noDb, limits: LIMITS, hmacKey: KEY }),
      ).toBe(true);
    }
  });

  it("asks the database for a known IP, and a database error reaches the caller", async () => {
    await expect(
      admitSignedOutRequest({ tenantId: "t", endpoint: "portal_link", ip: "203.0.113.9" }, { db: noDb, limits: LIMITS, hmacKey: KEY }),
    ).rejects.toThrow();
  });
});
