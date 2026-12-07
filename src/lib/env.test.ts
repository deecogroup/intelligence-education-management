import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

describe("parseEnv", () => {
  it("applies defaults", () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe("development");
    expect(env.APP_ROOT_DOMAIN).toBe("localhost:3000");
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
});
