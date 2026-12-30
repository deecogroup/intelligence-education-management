import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { axisTicks, linePoints, lineSegments, stackValueTops, VALUE_GAP, VALUE_MIN_TOP, TrendLine, type TrendLineGroup, type TrendLineSeries } from "./trend-line";
import { columnCentre, niceMax, topPercent } from "./scale";

describe("scale helpers for lines", () => {
  it("rounds the axis maximum up to a round number", () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(47_300_000)).toBe(50_000_000);
    expect(niceMax(12)).toBe(20);
    expect(niceMax(100)).toBe(100);
    expect(niceMax(2.2)).toBe(2.5);
  });
  it("measures from the top and centres on the column", () => {
    expect(topPercent(0, 100)).toBe(100);
    expect(topPercent(100, 100)).toBe(0);
    expect(topPercent(25, 100)).toBe(75);
    expect(topPercent(-5, 100)).toBe(100);
    expect(columnCentre(0, 4)).toBe(12.5);
    expect(columnCentre(3, 4)).toBe(87.5);
  });
  it("lists six ticks from the maximum down to zero", () => {
    expect(axisTicks(100)).toEqual([100, 80, 60, 40, 20, 0]);
    expect(linePoints([0, 50], 100)).toEqual([{ x: 25, y: 100 }, { x: 75, y: 50 }]);
  });
});

const series: TrendLineSeries[] = [
  { key: "a", label: "Tiền thu", color: "chart-1", line: "solid", marker: "circle", area: true },
  { key: "b", label: "Hoàn", color: "chart-3", line: "dashed", marker: "square" },
];
const group = (key: string, a: number, b: number, extra: Partial<TrendLineGroup> = {}): TrendLineGroup => ({
  key,
  shortLabel: `T${key}`,
  href: `/x?m=${key}`,
  ariaLabel: `Tháng ${key}: Tiền thu ${a} ₫; Hoàn ${b} ₫`,
  testId: `m-${key}`,
  points: [
    { seriesKey: "a", value: a, valueText: `${a}` },
    { seriesKey: "b", value: b, valueText: `${b}` },
  ],
  ...extra,
});
const html = (groups: TrendLineGroup[], s = series) => renderToStaticMarkup(<TrendLine series={s} groups={groups} axisText={(n) => `${n}`} caption="Diễn biến" testId="t" />);

describe("TrendLine", () => {
  it("draws one line per series with a dash style, a legend and one real link per month", () => {
    const out = html([group("1", 10, 2), group("2", 20, 4)]);
    expect(out.match(/<polyline/g)).toHaveLength(2);
    expect(out).toContain('stroke-dasharray="6 4"');
    expect(out).toContain('href="/x?m=1"');
    expect(out).toContain('aria-label="Tháng 2: Tiền thu 20 ₫; Hoàn 4 ₫"');
    expect(out).toContain('data-testid="t-legend"');
    expect(out).toContain("Tiền thu");
    expect(out).not.toContain("<script");
  });
  it("highlights the current month with a band, its word and printed values, and draws its markers hollow when provisional", () => {
    const g = group("2", 20, 4, { current: true, note: "Tháng này chưa kết thúc" });
    g.points = g.points.map((p) => ({ ...p, provisional: true }));
    const out = html([group("1", 10, 2), g]);
    expect(out).toContain('data-testid="t-current"');
    expect(out).toContain("Tháng này chưa kết thúc");
    expect(out).toContain("border-dashed");
  });
  it("anchors the printed values of the first and last month to the plot edge so they never overflow the chart", () => {
    const last = html([group("1", 10, 2), group("2", 20, 4), group("3", 30, 6, { current: true })]);
    expect(last).toContain("translate(-100%");
    expect(last).toContain("left:100%");
    const first = html([group("1", 10, 2, { current: true }), group("2", 20, 4)]);
    expect(first).toContain("translate(0%");
    const middle = html([group("1", 10, 2), group("2", 20, 4, { current: true }), group("3", 30, 6)]);
    expect(middle).toContain("translate(-50%");
  });
  it("shows a month without a target as plain text and never draws more than three series", () => {
    const out = html([group("1", 10, 2, { href: null })]);
    expect(out).toContain('role="img"');
    const four: TrendLineSeries[] = [...series, { ...series[0], key: "c" }, { ...series[0], key: "d" }];
    const withAll = (g: TrendLineGroup) => ({ ...g, points: [...g.points, { seriesKey: "c", value: 1, valueText: "1" }, { seriesKey: "d", value: 1, valueText: "1" }] });
    const out4 = html([withAll(group("1", 1, 1)), withAll(group("2", 2, 2))], four);
    expect(out4.match(/<polyline/g)).toHaveLength(3);
    expect(out4).not.toContain('data-series="d"');
  });
  it("breaks the line at a month without a point instead of drawing it through zero", () => {
    expect(lineSegments([10, null, 30, 40], 100)).toEqual([[{ x: 12.5, y: 90 }], [{ x: 62.5, y: 70 }, { x: 87.5, y: 60 }]]);
    const gap = group("2", 20, 4);
    gap.points = gap.points.filter((p) => p.seriesKey !== "b");
    const out = html([group("1", 10, 2), gap, group("3", 30, 6), group("4", 40, 8)]);
    expect(out.match(/data-series="a"/g)).toHaveLength(1);
    expect(out.match(/data-series="b"/g)).toHaveLength(1);
    expect(out).not.toContain('data-testid="t-point-b-2"');
  });
  it("does not draw a line for a single month, only its markers", () => {
    const out = html([group("1", 10, 2)]);
    expect(out).not.toContain("<polyline");
    expect(out).toContain('data-testid="t-point-a-1"');
  });
});

describe("TrendLine at phone width (12 months)", () => {
  const twelve = Array.from({ length: 12 }, (_, i) => group(String(i + 1), 10 + i, 9 + i, { current: i === 11 }));
  it("renders all 12 month labels as links, each with the full month in the accessible name (geometry is checked in the browser test)", () => {
    const out = html(twelve);
    expect(out.match(/data-testid="m-\d+"/g)).toHaveLength(12);
    expect(out.match(/aria-label="Tháng \d+: /g)).toHaveLength(12);
    // The "T" is dropped visually only; the visible text of every month is still its number.
    expect(out.match(/>T<\/span>\d+</g)).toHaveLength(12);
  });
  it("stacks the values of the highlighted month when the series are close", () => {
    const tops = stackValueTops([{ key: "a", top: 30 }, { key: "b", top: 32 }, { key: "c", top: 31 }]);
    expect(tops.get("b")).toBe(32);
    expect(tops.get("c")).toBe(32 - VALUE_GAP);
    expect(tops.get("a")).toBe(32 - 2 * VALUE_GAP);
    expect(stackValueTops([{ key: "a", top: 40 }, { key: "b", top: 60 }]).get("a")).toBe(40);
  });
  it("keeps stacked values inside the plot instead of drawing them over the legend", () => {
    const tops = stackValueTops([{ key: "a", top: 5 }, { key: "b", top: 6 }, { key: "c", top: 7 }]);
    const ys = ["a", "b", "c"].map((k) => tops.get(k) ?? -1);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(VALUE_MIN_TOP);
    expect(ys[0]).toBeLessThan(ys[1]);
    expect(ys[1]).toBeLessThan(ys[2]);
    expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(VALUE_GAP);
    expect(ys[2] - ys[1]).toBeGreaterThanOrEqual(VALUE_GAP);
  });
  it("prints the highlighted values at distinct heights", () => {
    const out = html(twelve);
    const tops = ["a", "b"].map((k) => out.match(new RegExp(`top:([\\d.]+)%[^"]*"[^>]*data-testid="t-value-${k}-12"`))?.[1]);
    expect(tops.every(Boolean)).toBe(true);
    expect(Math.abs(Number(tops[0]) - Number(tops[1]))).toBeGreaterThanOrEqual(VALUE_GAP);
  });
  it("below zero: round ticks under 0, a zero line, the point at its real value and the area down to the zero line", () => {
    const out = html([group("1", 10, 2), group("2", -10, 4), group("3", 20, 4)]);
    expect(out).toContain('data-zero-line="true"');
    expect(out).toContain("-10");
    // axis -10..20: zero is at 66.7% from the top, the -10 point on the bottom edge
    expect(out).toContain("top:100%");
    expect(out).toMatch(/<polygon points="[\d.]+,66\.7 /);
  });
  it("with only values from 0 up there is no zero line and the axis is the classic one", () => {
    const out = html([group("1", 10, 2), group("2", 20, 4)]);
    expect(out).not.toContain("data-zero-line");
    expect(out).toMatch(/<polygon points="[\d.]+,100 /);
  });
});
