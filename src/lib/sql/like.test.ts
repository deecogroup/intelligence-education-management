import { describe, expect, it } from "vitest";
import { escapeLike } from "./like";

describe("escapeLike", () => {
  it("escapes %, _ and backslash", () => {
    expect(escapeLike("%")).toBe(String.raw`\%`);
    expect(escapeLike("_")).toBe(String.raw`\_`);
    expect(escapeLike("\\")).toBe("\\\\");
    expect(escapeLike(String.raw`50%_a\b`)).toBe(String.raw`50\%\_a\\b`);
  });
  it("leaves plain text alone", () => {
    expect(escapeLike("Nguyễn An")).toBe("Nguyễn An");
  });
});
