import { describe, expect, it } from "vitest";
import { joinReasons } from "./service";

describe("joinReasons", () => {
  it("keeps distinct reasons side by side", () => {
    expect(joinReasons(["Ốm", null, "Ốm", "Về quê"])).toBe("Ốm / Về quê");
  });

  it("past 500 characters keeps the newest reason whole and cuts older ones", () => {
    const old = "a".repeat(400);
    const newest = "Về quê ăn cưới";
    const r = joinReasons([old, "b".repeat(200), newest]);
    expect(r.length).toBeLessThanOrEqual(500);
    expect(r.endsWith(` / ${newest}`)).toBe(true);
    expect(r).toContain("…");
  });

  it("never splits an emoji", () => {
    const r = joinReasons(["😷".repeat(300), "x".repeat(10)]);
    expect(r).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});
