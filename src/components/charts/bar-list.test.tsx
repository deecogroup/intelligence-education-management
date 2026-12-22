import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarList, type BarListItem } from "./bar-list";

const item = (key: string, value: number, href: string | null = `/x?m=${key}`): BarListItem => ({
  key,
  label: `Tháng ${key}`,
  value,
  href,
  ariaLabel: `Mở ${key}`,
  testId: `bar-${key}`,
});
const html = (items: BarListItem[]) => renderToStaticMarkup(<BarList items={items} caption="Ngừng học" testId="chart" />);

describe("BarList", () => {
  it("links a non-zero bar with its aria-label and prints label and value", () => {
    const out = html([item("1", 5), item("2", 10)]);
    expect(out).toContain("<a ");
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
  it("prints a custom value text", () => {
    const out = html([{ ...item("1", 5), valueText: "5 (25%)" }]);
    expect(out).toContain("5 (25%)");
    expect(out).toContain("<figure");
    expect(out).toContain("<figcaption");
  });
  it("draws a patterned bar for a provisional row and a plain one otherwise", () => {
    const plain = html([item("1", 5)]);
    const patterned = html([{ ...item("1", 5), pattern: "diagonal" }]);
    expect(plain).not.toContain("repeating-linear-gradient");
    expect(patterned).toContain("repeating-linear-gradient");
  });
  it("marks the own row with an outline and aria-current, and no other row", () => {
    const out = html([{ ...item("1", 5), highlight: true }, item("2", 3)]);
    expect(out.match(/aria-current="true"/g)).toHaveLength(1);
    expect(out).toContain('data-highlight="true"');
    expect(out).toContain("outline-2");
    expect(html([item("1", 5)])).not.toContain("aria-current");
  });
  it("prints an empty value text as nothing (a row without an amount draws no zero)", () => {
    const out = html([{ ...item("1", 0), valueText: "" }]);
    expect(out).not.toContain(">0<");
  });
  it("drops its own frame inside a dashboard panel and hides the caption visually", () => {
    const out = renderToStaticMarkup(<BarList items={[item("1", 5)]} caption="Ngừng học" testId="chart" framed={false} />);
    expect(out).not.toContain("rounded-lg border");
    expect(out).toContain('class="sr-only"');
    expect(out).toContain("rounded-full");
  });
  it("draws a provisional row with the light hatch, not the heavy default pattern", () => {
    const out = html([{ ...item("1", 5), pattern: "light" }]);
    expect(out).toContain("1.5px");
  });
  it("scales the bars to a fixed maximum when one is given (percentages on a 0 to 100 scale)", () => {
    const out = renderToStaticMarkup(<BarList items={[item("1", 25)]} caption="c" testId="chart" max={100} />);
    expect(out).toContain("--bar:25%");
    const auto = renderToStaticMarkup(<BarList items={[item("1", 25)]} caption="c" testId="chart" />);
    expect(auto).toContain("--bar:100%");
  });
});

describe("BarList note", () => {
  it("prints a note under the label with its own test id, outside the bar", () => {
    const out = renderToStaticMarkup(<BarList items={[{ ...item("1", 5, null), note: "Tạm tính: 3,2 triệu (chưa duyệt)" }]} caption="Lương" testId="chart" />);
    expect(out).toContain("Tạm tính: 3,2 triệu (chưa duyệt)");
    expect(out).toContain('data-testid="bar-1-note"');
    expect(out).toContain("--bar:100%");
  });
});
