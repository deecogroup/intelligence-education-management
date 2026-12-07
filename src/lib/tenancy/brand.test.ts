import { describe, expect, it } from "vitest";
import { safeBrandColor } from "./brand";

describe("safeBrandColor", () => {
  it("accepts 3- and 6-digit hex colors", () => {
    expect(safeBrandColor("#1d4ed8")).toBe("#1d4ed8");
    expect(safeBrandColor("#ABC")).toBe("#ABC");
  });

  it.each([null, undefined, "", "red", "#12345", "#1d4ed8; background:url(x)", "expression(1)"])(
    "rejects %j",
    (value) => {
      expect(safeBrandColor(value)).toBeUndefined();
    },
  );
});
