import { describe, expect, it } from "vitest";
import { DEV_ROOT_DOMAIN, parseEnv } from "./env";

describe("parseEnv", () => {
  it("applies defaults", () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe("development");
    expect(env.APP_ROOT_DOMAIN).toBe(DEV_ROOT_DOMAIN);
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it("allows the demo import wizard only on localhost", () => {
    expect(parseEnv({ FEATURE_IMPORT_WIZARD: "demo" }).FEATURE_IMPORT_WIZARD).toBe("demo");
    expect(() => parseEnv({ FEATURE_IMPORT_WIZARD: "demo", APP_ROOT_DOMAIN: "example.com" })).toThrow();
    expect(parseEnv({}).FEATURE_IMPORT_WIZARD).toBe("off");
  });

  it("rejects an invalid database URL", () => {
    expect(() => parseEnv({ DATABASE_URL: "not a url" })).toThrow();
  });

  it.each(["development", "test"])("keeps the localhost root domain default when NODE_ENV=%s", (NODE_ENV) => {
    expect(parseEnv({ NODE_ENV }).APP_ROOT_DOMAIN).toBe("localhost:3000");
  });

  it.each([undefined, "", "   "])("requires APP_ROOT_DOMAIN in production (%j)", (APP_ROOT_DOMAIN) => {
    expect(() => parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN })).toThrow(/APP_ROOT_DOMAIN/);
  });

  it("uses the configured root domain in production", () => {
    expect(
      parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1" }).APP_ROOT_DOMAIN,
    ).toBe("yourapp.com");
  });

  it("requires TRUSTED_PROXY_HOPS explicitly in production", () => {
    expect(() => parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com" })).toThrow(/TRUSTED_PROXY_HOPS/);
    expect(parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "0" }).TRUSTED_PROXY_HOPS).toBe(0);
    expect(parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1" }).TRUSTED_PROXY_HOPS).toBe(1);
  });

  it.each(["development", "test"])("defaults TRUSTED_PROXY_HOPS to 0 when NODE_ENV=%s", (NODE_ENV) => {
    expect(parseEnv({ NODE_ENV }).TRUSTED_PROXY_HOPS).toBe(0);
  });

  it("defaults TRUSTED_PROXY_HOPS to 0 and accepts small integers only", () => {
    expect(parseEnv({}).TRUSTED_PROXY_HOPS).toBe(0);
    expect(parseEnv({ TRUSTED_PROXY_HOPS: "1" }).TRUSTED_PROXY_HOPS).toBe(1);
    for (const bad of ["-1", "1.5", "6", "abc", "", "1e0", "0x1"]) {
      expect(() => parseEnv({ TRUSTED_PROXY_HOPS: bad }), bad).toThrow();
    }
  });

  describe("DEPLOY_ENV and OTP_CHANNEL (ADR 0009)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1" };

    it("defaults DEPLOY_ENV from NODE_ENV, failing safe to production", () => {
      expect(parseEnv({}).DEPLOY_ENV).toBe("development");
      expect(parseEnv({ NODE_ENV: "test" }).DEPLOY_ENV).toBe("development");
      expect(parseEnv(prod).DEPLOY_ENV).toBe("production");
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).DEPLOY_ENV).toBe("staging");
    });

    it.each(["development", "test"])("allows DEPLOY_ENV=%s only on localhost", (DEPLOY_ENV) => {
      expect(parseEnv({ DEPLOY_ENV }).DEPLOY_ENV).toBe(DEPLOY_ENV);
      expect(parseEnv({ ...prod, APP_ROOT_DOMAIN: "localhost:3000", DEPLOY_ENV }).DEPLOY_ENV).toBe(DEPLOY_ENV);
      expect(() => parseEnv({ ...prod, DEPLOY_ENV })).toThrow(/DEPLOY_ENV/);
    });

    it("rejects unknown DEPLOY_ENV and OTP_CHANNEL values", () => {
      expect(() => parseEnv({ DEPLOY_ENV: "prod" })).toThrow();
      expect(() => parseEnv({ OTP_CHANNEL: "email" })).toThrow();
    });

    it("uses the fake channel by default in development and test", () => {
      expect(parseEnv({}).OTP_CHANNEL).toBe("fake");
      expect(parseEnv({ DEPLOY_ENV: "test" }).OTP_CHANNEL).toBe("fake");
    });

    it("disables one-time codes on staging and production unless a channel is set", () => {
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).OTP_CHANNEL).toBeNull();
      expect(parseEnv(prod).OTP_CHANNEL).toBeNull();
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging", OTP_CHANNEL: "fake" }).OTP_CHANNEL).toBe("fake");
    });

    it("refuses the fake channel in production, naming the variable", () => {
      expect(() => parseEnv({ ...prod, OTP_CHANNEL: "fake" })).toThrow(/OTP_CHANNEL=fake/);
      expect(() => parseEnv({ ...prod, DEPLOY_ENV: "production", OTP_CHANNEL: "fake" })).toThrow(/DEPLOY_ENV=production/);
    });

    it.each(["sms", "zalo"])("refuses OTP_CHANNEL=%s until it is implemented", (OTP_CHANNEL) => {
      expect(() => parseEnv({ OTP_CHANNEL })).toThrow(/not implemented/);
      expect(() => parseEnv({ ...prod, OTP_CHANNEL })).toThrow(/not implemented/);
    });
  });
});
