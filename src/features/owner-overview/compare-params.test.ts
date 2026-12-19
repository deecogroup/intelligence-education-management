import { describe, expect, it } from "vitest";
import { bestFirstDir, compareQuery, parseCompareParams } from "./compare-params";

const NOW = "2026-12";
const B = "b0000000-0000-4000-8000-00000000000b";

describe("parseCompareParams", () => {
  it("opens on the last complete month, earned revenue, best first", () => {
    expect(parseCompareParams({}, NOW)).toEqual({ branchId: null, branchProblem: false, month: "2026-11", figure: "earnedVnd", sort: "earnedVnd", dir: "desc", sorted: false });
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
});
