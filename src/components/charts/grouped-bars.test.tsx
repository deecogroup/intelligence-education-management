import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GroupedBars, type ChartGroup, type ChartSeries } from "./grouped-bars";

const series: ChartSeries[] = [
  { key: "a", label: "Loại A", shortLabel: "A", color: "chart-1", pattern: "solid" },
  { key: "b", label: "Loại B", shortLabel: "B", color: "chart-2", pattern: "diagonal" },
];
const group = (key: string, a: number, b: number): ChartGroup => ({
  key,
  label: `Tháng ${key}`,
  shortLabel: `T${key}`,
  cells: [
    { seriesKey: "a", value: a, href: `/x?m=${key}&s=a`, ariaLabel: `Mở A ${key}`, testId: `bar-a-${key}` },
    { seriesKey: "b", value: b, href: `/x?m=${key}&s=b`, ariaLabel: `Mở B ${key}`, testId: `bar-b-${key}` },
  ],
});
const html = (groups: ChartGroup[], layout: "columns-from-lg" | "rows" = "columns-from-lg", s = series) =>
  renderToStaticMarkup(<GroupedBars series={s} groups={groups} layout={layout} caption="Theo tháng" testId="chart" />);

describe("GroupedBars", () => {
  it("links each non-zero cell with aria-label, title, test id and series", () => {
    const out = html([group("1", 5, 10)]);
    expect(out).toContain('href="/x?m=1&amp;s=a"');
    expect(out).toContain('aria-label="Mở A 1"');
    expect(out).toContain('title="Mở A 1"');
    expect(out).toContain('data-testid="bar-b-1"');
    expect(out).toContain('data-series="b"');
    expect(out.match(/<a /g)).toHaveLength(2);
    expect(out).toContain("<figcaption");
  });
  it("renders zero cells as spans, not links", () => {
    const out = html([group("1", 0, 3)]);
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain('data-testid="bar-a-1"');
  });
  it("scales all series against one shared maximum", () => {
    const out = html([group("1", 5, 10)]);
    expect(out).toContain("--bar:50%");
    expect(out).toContain("--bar:100%");
  });
  it("uses a colour and pattern class per series", () => {
    const out = html([group("1", 5, 10)]);
    expect(out).toContain("bg-chart-1");
    expect(out).toContain("bg-chart-2");
    expect(out).toContain("repeating-linear-gradient(45deg");
  });
  it("prints desktop values only while groups x series <= 48", () => {
    expect(html([group("1", 5, 10)])).toContain("lg:text-[10px]");
    const many = Array.from({ length: 25 }, (_, i) => group(String(i), 1, 2));
    const out = html(many);
    expect(out).not.toContain("lg:text-[10px]");
    expect(out).toContain('aria-label="Mở A 3"');
  });
  it("renders the group label once per group in the rows layout", () => {
    const out = html([group("1", 5, 10), group("2", 1, 1)], "rows");
    expect(out.match(/Tháng 1</g)).toHaveLength(1);
    expect(out.match(/Tháng 2</g)).toHaveLength(1);
  });
  it("marks a provisional bar with a dashed outline and the group's note, keeping its series pattern or taking the light hatch on a solid series", () => {
    const g = group("1", 5, 10);
    g.note = "Tháng hiện tại chưa kết thúc";
    g.cells[0].provisional = true;
    g.cells[1].provisional = true;
    const out = html([g]);
    expect(out).toContain('data-provisional="true"');
    expect(out.match(/data-provisional/g)).toHaveLength(2);
    expect(out.match(/outline-dashed/g)).toHaveLength(2);
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out).toContain('data-testid="chart-note-1"');
    // Each provisional bar keeps its own series pattern (no shared cross pattern).
    const cell = (key: string) => out.slice(out.indexOf(`data-series="${key}"`)).split("</a>")[0];
    expect(cell("b")).toContain("repeating-linear-gradient(45deg");
    expect(cell("b")).not.toContain("repeating-linear-gradient(0deg");
    // A provisional bar of a solid series gets the light hatch (thin stripes every 8 px, #390), a solid bar of the same chart none.
    expect(cell("a")).toContain("repeating-linear-gradient(135deg");
    expect(cell("a")).toContain("1.5px");
    const plain = html([group("1", 5, 10)]);
    expect(plain).not.toContain("outline-dashed");
    expect(plain).not.toContain("data-provisional");
    expect(plain).not.toContain("repeating-linear-gradient(135deg");
  });
  it("a provisional cell of 0 has no outline marker (a zero bar stays a zero-height bar)", () => {
    const g = group("1", 0, 10);
    g.cells[0].provisional = true;
    g.cells[1].provisional = true;
    const out = html([g]);
    expect(out.match(/outline-dashed/g)).toHaveLength(1);
    const zero = out.slice(out.indexOf('data-series="a"')).split("</span></span></span>")[0];
    expect(zero).not.toContain("outline-dashed");
  });
});
