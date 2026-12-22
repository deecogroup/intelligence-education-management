import { describe, expect, it } from "vitest";
import { figureByKey } from "./compare-figures";
import { comparisonFileName, comparisonSheets, type CompareExportLabels } from "./compare-export";
import type { CompareRow } from "./compare-model";

const labels: CompareExportLabels = { sheet: "So sánh", title: (m) => `Tháng ${m}`, branch: "Chi nhánh", best: "Tốt nhất", worst: "Kém nhất", figure: (k) => `L:${k}` };
const figures = ["earnedVnd", "active", "renewalRate"].map((k) => figureByKey(k)!);
const rows: CompareRow[] = [
  { branchId: "a", name: "Chi nhánh A", values: { earnedVnd: 300, active: 4, renewalRate: 42.86 } },
  { branchId: "b", name: "Chi nhánh B", values: { earnedVnd: 100, active: 9, renewalRate: null } },
];
const extremes = { earnedVnd: { best: ["a"], worst: ["b"] }, active: { best: ["b"], worst: ["a"] }, renewalRate: { best: [], worst: [] } };

describe("comparisonSheets", () => {
  const [sheet] = comparisonSheets({ month: "2026-11", rows, figures, extremes }, labels);
  it("has a title, a header and one row per branch in the given order", () => {
    expect(sheet.name).toBe("So sánh");
    expect(sheet.rows[0]).toEqual(["Tháng 2026-11"]);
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
      { branchId: "a", name: "A", values: { fillRate: 66.666, cancelled: 3, portalSignIns: 12, consentRate: null } },
      { branchId: "b", name: "B", values: { fillRate: 100, cancelled: 0, portalSignIns: 0, consentRate: 79.2 } },
    ];
    const [t] = comparisonSheets({ month: "2026-11", rows: r, figures: f, extremes: {} }, labels);
    expect(t.rows[1].slice(1, 5)).toEqual(["L:fillRate", "L:cancelled", "L:portalSignIns", "L:consentRate"]);
    expect(t.rows[2].slice(1, 5)).toEqual([66.7, 3, 12, null]);
    expect(t.rows[3].slice(1, 5)).toEqual([100, 0, 0, 79.2]);
  });
  it("names the file with month and date", () => {
    expect(comparisonFileName("2026-11", "2026-12-19")).toBe("so-sanh-chi-nhanh-2026-11-20261219.xlsx");
  });
});
