import { describe, expect, it } from "vitest";
import { levelMatches, normalizeLevel, orderByPlacementLevel } from "./level";

// The suggested level when enrolling (issue #165 AC2, defaults row 359): NFC, trimmed, case-insensitive.
const course = (id: string, level: string | null) => ({ id, level });

describe("levelMatches", () => {
  it("ignores case, outer and repeated spaces and Unicode form", () => {
    expect(levelMatches("Starters", " starters ")).toBe(true);
    expect(levelMatches("Pre  A1", "pre a1")).toBe(true);
    expect(levelMatches("Cấp độ 1", "cấp độ 1".normalize("NFD"))).toBe(true);
    expect(normalizeLevel("  ĐẦU  Vào ")).toBe("đầu vào");
  });

  it("never matches an empty or missing level on either side, nor a different level", () => {
    expect(levelMatches(null, "A1")).toBe(false);
    expect(levelMatches("A1", null)).toBe(false);
    expect(levelMatches("", "")).toBe(false);
    expect(levelMatches("A1", "A2")).toBe(false);
    expect(levelMatches("A1 Plus", "A1")).toBe(false);
  });
});

describe("orderByPlacementLevel", () => {
  it("lists the matching courses first in their order, then the rest in theirs; preselects one match", () => {
    const r = orderByPlacementLevel([course("a", "A1"), course("b", "Movers"), course("c", null), course("d", "A2")], "movers");
    expect(r.courses.map((c) => c.id)).toEqual(["b", "a", "c", "d"]);
    expect([...r.matchingIds]).toEqual(["b"]);
    expect(r.preselectId).toBe("b");
  });

  it("preselects nothing for several matches, but still lists them first", () => {
    const r = orderByPlacementLevel([course("a", "A1"), course("b", "Movers"), course("c", " movers ")], "Movers");
    expect(r.courses.map((c) => c.id)).toEqual(["b", "c", "a"]);
    expect(r.preselectId).toBeNull();
  });

  it("changes nothing without a suggestion or without a matching course; every course stays available", () => {
    const list = [course("a", "A1"), course("b", "A2")];
    for (const suggested of [null, undefined, "", "Flyers"]) {
      const r = orderByPlacementLevel(list, suggested);
      expect(r.courses).toEqual(list);
      expect(r.matchingIds.size).toBe(0);
      expect(r.preselectId).toBeNull();
    }
  });
});
