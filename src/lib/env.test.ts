import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

describe("parseEnv", () => {
  it("applies defaults", () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe("development");
    expect(env.APP_ROOT_DOMAIN).toBe("localhost:3000");
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it("rejects an invalid database URL", () => {
    expect(() => parseEnv({ DATABASE_URL: "not a url" })).toThrow();
  });
});
