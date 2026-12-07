import { describe, expect, it } from "vitest";
import vi from "../../messages/vi.json";

function leaves(obj: unknown, prefix = ""): [string, unknown][] {
  if (obj && typeof obj === "object") {
    return Object.entries(obj).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
  }
  return [[prefix, obj]];
}

describe("Vietnamese messages", () => {
  it("has a non-empty string for every key", () => {
    for (const [key, value] of leaves(vi)) {
      expect(typeof value, key).toBe("string");
      expect((value as string).trim().length, key).toBeGreaterThan(0);
    }
  });
});
