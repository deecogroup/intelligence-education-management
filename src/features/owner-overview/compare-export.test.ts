import { describe, expect, it } from "vitest";
import { figureByKey, visibleFigures } from "./compare-figures";
import { comparisonFileName, comparisonSheets, type CompareExportLabels } from "./compare-export";
import type { CompareRow } from "./compare-model";

const labels: CompareExportLabels = { sheet: (by) => (by === "branch" ? "So sánh" : `So sánh ${by}`), title: (m, by) => `Tháng ${m} ${by}`, first: (by) => (by === "branch" ? "Chi nhánh" : by === "course" ? "Khóa học" : "Trình độ"), noLevel: "Chưa đặt trình độ", best: "Tốt nhất", worst: "Kém nhất", figure: (k) => `L:${k}` };
const figures = ["earnedVnd", "active", "renewalRate"].map((k) => figureByKey(k)!);
const rows: CompareRow[] = [
  { id: "a", name: "Chi nhánh A", values: { earnedVnd: 300, active: 4, renewalRate: 42.86 } },
  { id: "b", name: "Chi nhánh B", values: { earnedVnd: 100, active: 9, renewalRate: null } },
];
const extremes = { earnedVnd: { best: ["a"], worst: ["b"] }, active: { best: ["b"], worst: ["a"] }, renewalRate: { best: [], worst: [] } };

describe("comparisonSheets", () => {
  const [sheet] = comparisonSheets({ month: "2026-11", rows, figures, extremes }, labels);
  it("has a title, a header and one row per branch in the given order", () => {
    expect(sheet.name).toBe("So sánh");
    expect(sheet.rows[0]).toEqual(["Tháng 2026-11 branch"]);
    expect(sheet.rows[1]).toEqual(["Chi nhánh", "L:earnedVnd", "L:active", "L:renewalRate", "Tốt nhất", "Kém nhất"]);
    expect(sheet.rows.map((r) => r[0]).slice(2)).toEqual(["Chi nhánh A", "Chi nhánh B"]);
  });
  it("writes VND as vnd cells, counts as numbers, rates with one decimal, null as empty", () => {
    expect(sheet.rows[2].slice(1, 4)).toEqual([{ vnd: 300 }, 4, 42.9]);
    expect(sheet.rows[3].slice(1, 4)).toEqual([{ vnd: 100 }, 9, null]);
  });
  it("names best and worst figures in words", () => {
    expect(sheet.rows[2].slice(4)).toEqual(["L:earnedVnd", "L:active"]);
    expect(sheet.rows[3].slice(4)).toEqual(["L:active", "L:earnedVnd"]);
  });
  it("writes the teaching and parents columns as numbers: rates with one decimal, counts as they are, null empty (#158)", () => {
    const f = ["fillRate", "cancelled", "portalSignIns", "consentRate"].map((k) => figureByKey(k)!);
    const r: CompareRow[] = [
      { id: "a", name: "A", values: { fillRate: 66.666, cancelled: 3, portalSignIns: 12, consentRate: null } },
      { id: "b", name: "B", values: { fillRate: 100, cancelled: 0, portalSignIns: 0, consentRate: 79.2 } },
    ];
    const [t] = comparisonSheets({ month: "2026-11", rows: r, figures: f, extremes: {} }, labels);
    expect(t.rows[1].slice(1, 5)).toEqual(["L:fillRate", "L:cancelled", "L:portalSignIns", "L:consentRate"]);
    expect(t.rows[2].slice(1, 5)).toEqual([66.7, 3, 12, null]);
    expect(t.rows[3].slice(1, 5)).toEqual([100, 0, 0, 79.2]);
  });
  it("has the Zalo column, with one decimal, only while FEATURE_ZALO_LINKING is on (#514)", () => {
    const r: CompareRow[] = [{ id: "a", name: "A", values: { zaloLinked: 79.23 } }];
    for (const zaloLinking of [true, false]) {
      const f = visibleFigures(() => true, { zaloLinking });
      const [t] = comparisonSheets({ month: "2026-11", rows: r, figures: f, extremes: {} }, labels);
      const at = t.rows[1].indexOf("L:zaloLinked");
      expect(at > -1).toBe(zaloLinking);
      if (zaloLinking) expect(t.rows[2][at]).toBe(79.2);
    }
  });
  it("names the file with month and date", () => {
    expect(comparisonFileName("2026-11", "2026-12-19")).toBe("so-sanh-chi-nhanh-2026-11-20261219.xlsx");
  });
  it("names the course and level files and their first column (#505)", () => {
    expect(comparisonFileName("2026-11", "2026-12-19", "course")).toBe("so-sanh-khoa-hoc-2026-11-20261219.xlsx");
    expect(comparisonFileName("2026-11", "2026-12-19", "level")).toBe("so-sanh-trinh-do-2026-11-20261219.xlsx");
    const g = ["earnedVnd", "left"].map((k) => figureByKey(k)!);
    const [c] = comparisonSheets({ month: "2026-11", by: "level", rows: [{ id: "a1", name: "A1", values: { earnedVnd: 500, left: 2 } }], figures: g, extremes: { earnedVnd: { best: [], worst: [] }, left: { best: ["a1"], worst: [] } } }, labels);
    expect(c.name).toBe("So sánh level");
    expect(c.rows[0]).toEqual(["Tháng 2026-11 level"]);
    expect(c.rows[1]).toEqual(["Trình độ", "L:earnedVnd", "L:left", "Tốt nhất", "Kém nhất"]);
    expect(c.rows[2]).toEqual(["A1", { vnd: 500 }, 2, "L:left", null]);
  });
});
