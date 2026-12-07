import { describe, expect, it } from "vitest";
import { DEV_ROOT_DOMAIN, parseEnv } from "./env";

describe("parseEnv", () => {
  it("applies defaults", () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe("development");
    expect(env.APP_ROOT_DOMAIN).toBe(DEV_ROOT_DOMAIN);
    expect(env.DATABASE_URL).toBeUndefined();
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
    expect(parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com" }).APP_ROOT_DOMAIN).toBe("yourapp.com");
  });
});
