import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FigureCard } from "./figure-card";

const base = { label: "Tiền đã thu", text: "1,2 triệu", fullText: "1.200.000 ₫", value: 1_200_000, testId: "k", valueTestId: "kv" };

describe("FigureCard", () => {
  it("prints the short form and the full amount for screen readers", () => {
    const html = renderToStaticMarkup(<FigureCard {...base} href={null} />);
    expect(html).toContain("1,2 triệu");
    expect(html).toContain('class="sr-only">1.200.000 ₫');
    expect(html).toContain('data-value="1200000"');
  });

  it("is a link only when it has a target", () => {
    expect(renderToStaticMarkup(<FigureCard {...base} href={null} />)).not.toContain("<a ");
    expect(renderToStaticMarkup(<FigureCard {...base} href="/staff/x" />)).toContain('href="/staff/x"');
  });

  it("renders every change line and marks a provisional card with its word", () => {
    const html = renderToStaticMarkup(
      <FigureCard {...base} href={null} badge="Tạm tính" changes={[{ testId: "c1", content: "a" }, { testId: "c2", content: "b" }]} />,
    );
    expect(html).toContain('data-testid="c1"');
    expect(html).toContain('data-testid="c2"');
    expect(html).toContain("Tạm tính");
    expect(html).toContain('data-provisional="true"');
  });

  it("has no provisional marker without a badge", () => {
    expect(renderToStaticMarkup(<FigureCard {...base} href={null} />)).not.toContain("data-provisional");
  });
});
