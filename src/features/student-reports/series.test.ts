import { describe, expect, it } from "vitest";
import { emptyFigures, type FigureKind } from "./model";
import { parseHiddenSeries, STUDENT_REPORT_SERIES, toggleHidden, visibleSeries } from "./series";

const ALL: FigureKind[] = ["new", "renewal", "returning", "left"];

describe("registry", () => {
  it("has unique kinds covering every FigureKind and distinct colours and patterns", () => {
    const kinds = STUDENT_REPORT_SERIES.map((s) => s.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect([...kinds].sort()).toEqual([...ALL].sort());
    expect(new Set(STUDENT_REPORT_SERIES.map((s) => s.color)).size).toBe(kinds.length);
    expect(new Set(STUDENT_REPORT_SERIES.map((s) => s.pattern)).size).toBe(kinds.length);
  });
  it("reads each value from the figures", () => {
    const f = { ...emptyFigures(), newCount: 1, renewalCount: 2, returningCount: 3, leftCount: 4 };
    expect(STUDENT_REPORT_SERIES.map((s) => s.value(f))).toEqual([1, 2, 3, 4]);
  });
});

describe("parseHiddenSeries", () => {
  it("drops unknown values and duplicates, takes a string or an array", () => {
    expect(parseHiddenSeries("left,bogus,left")).toEqual(["left"]);
    expect(parseHiddenSeries(["new", "left"])).toEqual(["new", "left"]);
    expect(parseHiddenSeries(undefined)).toEqual([]);
  });
  it("never hides everything", () => {
    expect(parseHiddenSeries("new,renewal,returning,left")).toEqual([]);
  });
});

describe("toggleHidden and visibleSeries", () => {
  it("adds and removes", () => {
    expect(toggleHidden([], "left")).toEqual(["left"]);
    expect(toggleHidden(["left", "new"], "left")).toEqual(["new"]);
  });
  it("refuses to hide the last visible series", () => {
    expect(toggleHidden(["new", "renewal", "returning"], "left")).toBeNull();
  });
  it("keeps registry order", () => {
    expect(visibleSeries(["renewal"]).map((s) => s.kind)).toEqual(["new", "returning", "left"]);
  });
});
