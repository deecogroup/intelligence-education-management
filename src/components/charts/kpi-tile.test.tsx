import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deltaTone, KpiTile, type KpiDelta } from "./kpi-tile";

const up: KpiDelta = { direction: "up", text: "+12%", srText: "Tăng 1.300.000 ₫ (12%) so với kỳ trước", tone: "good" };

describe("deltaTone", () => {
  it("is good when the direction is the welcome one, bad when not, neutral without a judgement", () => {
    expect(deltaTone("up", true)).toBe("good");
    expect(deltaTone("up", false)).toBe("bad");
    expect(deltaTone("down", false)).toBe("good");
    expect(deltaTone("down", true)).toBe("bad");
    expect(deltaTone("up", null)).toBe("neutral");
    expect(deltaTone("flat", true)).toBe("neutral");
    expect(deltaTone("previousZero", false)).toBe("neutral");
  });
});

describe("KpiTile", () => {
  const base = { label: "Tiền thu trong tháng", value: "12,5 triệu", valueFull: "12.500.000 ₫", testId: "k" };
  it("prints the label and short value, with the full amount as the accessible name of the value", () => {
    const out = renderToStaticMarkup(<KpiTile {...base} />);
    expect(out).toContain("Tiền thu trong tháng");
    expect(out).toContain('<span aria-hidden="true">12,5 triệu</span><span class="sr-only">12.500.000 ₫</span>');
    expect(out).not.toMatch(/<span[^>]*aria-label/);
  });
  it("is a plain block without href and one link with href", () => {
    expect(renderToStaticMarkup(<KpiTile {...base} />)).not.toContain("<a ");
    const out = renderToStaticMarkup(<KpiTile {...base} href="/x?m=1" />);
    expect(out).toContain('<a ');
    expect(out).toContain('href="/x?m=1"');
    expect(out).toContain('data-testid="k"');
  });
  it("shows the change with an arrow, signed text and a full-amount sentence for screen readers", () => {
    const out = renderToStaticMarkup(<KpiTile {...base} delta={up} />);
    expect(out).toContain("▲");
    expect(out).toContain("+12%");
    expect(out).toContain("sr-only");
    expect(out).toContain("Tăng 1.300.000 ₫ (12%) so với kỳ trước");
    expect(out).toContain('data-direction="up"');
    expect(out).toContain("text-success");
  });
  it("shows no arrow when the previous period is zero", () => {
    const out = renderToStaticMarkup(<KpiTile {...base} delta={{ direction: "previousZero", text: "Kỳ trước: 0", srText: "Kỳ trước: 0", tone: "neutral" }} />);
    expect(out).not.toContain("▲");
    expect(out).not.toContain("▼");
    expect(out).toContain("Kỳ trước: 0");
  });
  it("draws a sparkline only with at least two values and marks a provisional figure with its word", () => {
    expect(renderToStaticMarkup(<KpiTile {...base} spark={[1]} sparkLabel="x" />)).not.toContain("<svg");
    const out = renderToStaticMarkup(<KpiTile {...base} spark={[1, 2]} sparkLabel="2 tháng gần nhất" provisionalLabel="Tạm tính" />);
    expect(out).toContain("<svg");
    expect(out).toContain("2 tháng gần nhất");
    expect(out).toContain("Tạm tính");
  });
});
