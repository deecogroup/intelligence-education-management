import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgressBar } from "./progress-bar";

describe("ProgressBar", () => {
  it("is a progressbar with the caller's name and the percent as its value", () => {
    const out = renderToStaticMarkup(<ProgressBar percent={62} label="Tiến độ chỉ tiêu" testId="p" />);
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-label="Tiến độ chỉ tiêu"');
    expect(out).toContain('aria-valuenow="62"');
    expect(out).toContain("width:62%");
    expect(out).toContain('data-testid="p"');
  });
  it("caps the bar at 100% but keeps counting in the caller's text (108% is a full bar)", () => {
    const out = renderToStaticMarkup(<ProgressBar percent={108} label="x" />);
    expect(out).toContain('aria-valuenow="100"');
    expect(out).toContain("width:100%");
  });
  it("never draws below 0, and draws an empty track with no value when there is no target", () => {
    expect(renderToStaticMarkup(<ProgressBar percent={-5} label="x" />)).toContain("width:0%");
    const none = renderToStaticMarkup(<ProgressBar percent={null} label="x" />);
    expect(none).not.toContain("aria-valuenow");
    expect(none).toContain("width:0%");
  });
  it("marks a provisional figure with a pattern and a dashed outline, not colour alone", () => {
    const out = renderToStaticMarkup(<ProgressBar percent={40} label="x" provisional />);
    expect(out).toContain("outline-dashed");
    expect(out).toContain("repeating-linear-gradient");
    expect(renderToStaticMarkup(<ProgressBar percent={40} label="x" />)).not.toContain("outline-dashed");
  });
  it("has a taller md size", () => {
    expect(renderToStaticMarkup(<ProgressBar percent={1} label="x" size="md" />)).toContain("h-3");
    expect(renderToStaticMarkup(<ProgressBar percent={1} label="x" />)).toContain("h-2");
  });
});
