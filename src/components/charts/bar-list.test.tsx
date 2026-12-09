import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarList, type BarListItem } from "./bar-list";

const item = (key: string, value: number, href: string | null = `/x?m=${key}`): BarListItem => ({
  key,
  label: `Tháng ${key}`,
  shortLabel: `T${key}`,
  value,
  href,
  ariaLabel: `Mở ${key}`,
  testId: `bar-${key}`,
});
const html = (items: BarListItem[], layout: "rows" | "columns-from-lg" = "rows") =>
  renderToStaticMarkup(<BarList items={items} layout={layout} tone="primary" caption="Ghi danh mới" testId="chart" />);

describe("BarList", () => {
  it("links a non-zero bar with its aria-label and prints label and value", () => {
    const out = html([item("1", 5), item("2", 10)]);
    expect(out).toContain('<a ');
    expect(out).toContain('href="/x?m=1"');
    expect(out).toContain('aria-label="Mở 1"');
    expect(out).toContain("Tháng 1");
    expect(out).toContain(">5<");
    expect(out).toContain("--bar:50%");
    expect(out).toContain("--bar:100%");
  });
  it("does not link a zero bar or a bar without a target, and still prints it", () => {
    const out = html([item("1", 0), item("2", 3, null)]);
    expect(out).not.toContain("<a ");
    expect(out).toContain('data-testid="bar-1"');
    expect(out).toContain(">0<");
  });
  it("prints a custom value text and the short label for columns", () => {
    const out = html([{ ...item("1", 5), valueText: "5 (25%)" }], "columns-from-lg");
    expect(out).toContain("5 (25%)");
    expect(out).toContain("T1");
    expect(out).toContain("<figure");
    expect(out).toContain("<figcaption");
  });
});
