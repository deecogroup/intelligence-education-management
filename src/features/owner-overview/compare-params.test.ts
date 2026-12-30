import { describe, expect, it } from "vitest";
import { bestFirstDir, compareDefaultBy, compareQuery, parseCompareParams } from "./compare-params";

const NOW = "2026-12";
const B = "b0000000-0000-4000-8000-00000000000b";

describe("parseCompareParams", () => {
  it("opens on the last complete month, earned revenue, best first", () => {
    expect(parseCompareParams({}, NOW)).toEqual({ branchId: null, branchProblem: false, month: "2026-11", by: "branch", figure: "earnedVnd", sort: "earnedVnd", dir: "desc", sorted: false });
  });
  it("accepts the current month and any of the last 12", () => {
    expect(parseCompareParams({ month: "2026-12" }, NOW).month).toBe("2026-12");
    expect(parseCompareParams({ month: "2026-01" }, NOW).month).toBe("2026-01");
    expect(parseCompareParams({ month: "2025-01" }, NOW).month).toBe("2026-11");
    expect(parseCompareParams({ month: "nope" }, NOW).month).toBe("2026-11");
  });
  it("falls back silently on unknown figure, sort and dir", () => {
    const p = parseCompareParams({ figure: "bogus", sort: "worse", dir: "sideways" }, NOW);
    expect([p.figure, p.sort, p.dir]).toEqual(["earnedVnd", "earnedVnd", "desc"]);
  });
  it("sorts by the figure chosen, and lower-is-better figures start ascending", () => {
    expect(parseCompareParams({ figure: "left" }, NOW)).toMatchObject({ figure: "left", sort: "left", dir: "asc" });
    expect(parseCompareParams({ figure: "left", sort: "active" }, NOW)).toMatchObject({ sort: "active", dir: "desc", sorted: true });
    expect(parseCompareParams({ sort: "bogus" }, NOW).sorted).toBe(false);
    expect(parseCompareParams({ figure: "left", dir: "desc" }, NOW).dir).toBe("desc");
    expect(bestFirstDir("refundVnd")).toBe("asc");
  });
  it("reads the branch like the other sections", () => {
    expect(parseCompareParams({ branch: B.toUpperCase() }, NOW).branchId).toBe(B);
    expect(parseCompareParams({ branch: "x" }, NOW)).toMatchObject({ branchId: null, branchProblem: true });
  });
});

describe("compareQuery", () => {
  it("leaves out empty values", () => {
    expect(compareQuery({})).toBe("");
    expect(compareQuery({ branchId: B, month: "2026-10", figure: "left", sort: "active", dir: "asc" })).toBe(`?branch=${B}&month=2026-10&figure=left&sort=active&dir=asc`);
    expect(compareQuery({ month: null, figure: "" })).toBe("");
  });

  describe("the course and level views (#505)", () => {
    it("by is branch unless asked; an unknown value falls back to the default view", () => {
      expect(parseCompareParams({}, NOW).by).toBe("branch");
      expect(parseCompareParams({ by: "course" }, NOW).by).toBe("course");
      expect(parseCompareParams({ by: "level" }, NOW).by).toBe("level");
      expect(parseCompareParams({ by: "teacher" }, NOW).by).toBe("branch");
      expect(parseCompareParams({ by: "teacher" }, NOW, "course").by).toBe("course");
      expect(parseCompareParams({}, NOW, compareDefaultBy(1)).by).toBe("course");
      expect(parseCompareParams({ by: "branch" }, NOW, compareDefaultBy(1)).by).toBe("branch");
      expect(compareDefaultBy(2)).toBe("branch");
    });
    it("a figure that exists only per branch falls back to earned revenue in a course or level view", () => {
      for (const by of ["course", "level"] as const) {
        const p = parseCompareParams({ by, figure: "renewalRate", sort: "fillRate" }, NOW);
        expect(p).toMatchObject({ figure: "earnedVnd", sort: "earnedVnd", sorted: false });
        expect(parseCompareParams({ by, figure: "left", sort: "active" }, NOW)).toMatchObject({ figure: "left", sort: "active", dir: "desc", sorted: true });
      }
      expect(parseCompareParams({ by: "branch", figure: "renewalRate" }, NOW).figure).toBe("renewalRate");
    });
    it("the best-first direction follows the figure: fewer students who left is best", () => {
      expect(parseCompareParams({ by: "course", figure: "left" }, NOW).dir).toBe("asc");
      expect(parseCompareParams({ by: "level", figure: "new" }, NOW).dir).toBe("desc");
    });
    it("compareQuery writes by only when it is not the default view", () => {
      expect(compareQuery({ by: "branch", month: "2026-10" })).toBe("?month=2026-10");
      expect(compareQuery({ by: "level", month: "2026-10" })).toBe("?by=level&month=2026-10");
      expect(compareQuery({ by: "course", defaultBy: "course" })).toBe("");
      expect(compareQuery({ by: "branch", defaultBy: "course" })).toBe("?by=branch");
    });
  });
});
