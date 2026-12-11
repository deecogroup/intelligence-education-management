import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ColumnTrend, type ColumnTrendBar } from "./column-trend";

const series = { label: "Đã duyệt", color: "chart-1", pattern: "solid" } as const;
const bar = (key: string, value: number, href: string | null = `/x/${key}`): ColumnTrendBar => ({ key, shortLabel: key, value, valueText: `v${value}`, href, ariaLabel: `Kỳ ${key}: ${value} ₫`, testId: `bar-${key}` });
const html = (bars: ColumnTrendBar[]) => renderToStaticMarkup(<ColumnTrend series={series} bars={bars} caption="Xu hướng" testId="trend" />);

describe("ColumnTrend", () => {
  it("draws one column per bar, in the order given, with caption and legend", () => {
    const out = html([bar("a", 100), bar("b", 200)]);
    expect(out.indexOf('data-testid="bar-a"')).toBeLessThan(out.indexOf('data-testid="bar-b"'));
    expect(out).toContain("Xu hướng");
    expect(out).toContain("Đã duyệt");
  });
  it("sizes bars against the largest value and keeps the printed text apart from the value", () => {
    const out = html([bar("a", 100), bar("b", 400)]);
    expect(out).toContain("--bar:25%");
    expect(out).toContain("--bar:100%");
    expect(out).toContain(">v400<");
  });
  it("links bars above zero only, with the full amount in the accessible name", () => {
    const out = html([bar("a", 0), bar("b", 5), bar("c", 7, null)]);
    expect(out).toMatch(/<span[^>]*data-testid="bar-a"[^>]*role="img"/);
    expect(out).toMatch(/<a[^>]*href="\/x\/b"/);
    expect(out).toMatch(/<span[^>]*data-testid="bar-c"[^>]*role="img"/);
    expect(out).toContain('aria-label="Kỳ b: 5 ₫"');
  });
  it("gives every column the 2.75rem touch size", () => {
    expect(html([bar("a", 1)])).toContain("min-w-touch");
  });
});
