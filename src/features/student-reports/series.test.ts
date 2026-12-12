import { describe, expect, it } from "vitest";
import { emptyFigures, type FigureKind } from "./model";
import { STUDENT_CHART_SERIES, STUDENT_REPORT_SERIES, STUDENT_TILE_SERIES } from "./series";

const ALL: FigureKind[] = ["new", "renewal", "returning", "left"];

describe("registry", () => {
  it("has unique kinds covering every FigureKind, all with solid fills", () => {
    const kinds = STUDENT_REPORT_SERIES.map((s) => s.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect([...kinds].sort()).toEqual([...ALL].sort());
    expect(STUDENT_REPORT_SERIES.filter((s) => s.pattern !== "solid")).toEqual([]);
  });
  it("reads each value from the figures", () => {
    const f = { ...emptyFigures(), newCount: 1, renewalCount: 2, returningCount: 3, leftCount: 4 };
    expect(STUDENT_REPORT_SERIES.map((s) => s.value(f))).toEqual([1, 2, 3, 4]);
  });
  it("charts and tiles are new enrolments and leavers only; a rise in leavers is unwelcome", () => {
    expect(STUDENT_CHART_SERIES.map((s) => s.kind)).toEqual(["new", "left"]);
    expect(STUDENT_TILE_SERIES.map((s) => s.kind)).toEqual(["new", "left"]);
    expect(STUDENT_REPORT_SERIES.find((s) => s.kind === "left")?.moreIsBetter).toBe(false);
  });
});
