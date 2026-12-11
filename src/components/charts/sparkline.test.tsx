import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Sparkline, sparkPoints } from "./sparkline";

describe("sparkPoints", () => {
  it("puts the highest value at the top and the lowest at the bottom, oldest on the left", () => {
    const p = sparkPoints([1, 3, 2], 96, 28, 3);
    expect(p[0].x).toBe(3);
    expect(p[2].x).toBe(93);
    expect(p[1].y).toBe(3);
    expect(p[0].y).toBe(25);
  });
  it("draws a flat series at mid height and one value in the middle", () => {
    expect(sparkPoints([5, 5, 5]).every((p) => p.y === 14)).toBe(true);
    expect(sparkPoints([7])).toEqual([{ x: 48, y: 14 }]);
    expect(sparkPoints([])).toEqual([]);
  });
});

describe("Sparkline", () => {
  it("is an image with the caller's summary and no link or script", () => {
    const out = renderToStaticMarkup(<Sparkline values={[1, 2, 3]} ariaLabel="3 tháng gần nhất" testId="s" />);
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="3 tháng gần nhất"');
    expect(out).toContain("<polyline");
    expect(out).not.toContain("<a ");
  });
  it("is hidden from assistive technology, not an unnamed image, without a summary", () => {
    const out = renderToStaticMarkup(<Sparkline values={[1, 2]} ariaLabel="" />);
    expect(out).toContain('aria-hidden="true"');
    expect(out).not.toContain('role="img"');
  });
  it("renders nothing without values", () => {
    expect(renderToStaticMarkup(<Sparkline values={[]} ariaLabel="x" />)).toBe("");
  });
});
