import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardPanel, DashboardSkeleton } from "./dashboard-panel";

describe("DashboardPanel", () => {
  it("is a labelled section with an h2 title, subtitle, actions and body", () => {
    const out = renderToStaticMarkup(
      <DashboardPanel testId="p" title="Diễn biến" subtitle="6 tháng" actions={<a href="#t">Bảng</a>}>
        <p>nội dung</p>
      </DashboardPanel>,
    );
    expect(out).toContain('<h2 id="p-title"');
    expect(out).toContain('aria-labelledby="p-title"');
    expect(out).toContain("6 tháng");
    expect(out).toContain("Bảng");
    expect(out).toContain("nội dung");
    expect(out).not.toContain("<details");
  });
  it("folds the help into a details element, only when both label and text are given", () => {
    const withHelp = renderToStaticMarkup(
      <DashboardPanel testId="p" title="T" helpLabel="Giải thích" help="Tiền thu là…">
        x
      </DashboardPanel>,
    );
    expect(withHelp).toContain("<details");
    expect(withHelp).toContain("Giải thích");
    expect(withHelp).toContain("Tiền thu là…");
    expect(renderToStaticMarkup(<DashboardPanel testId="p" title="T" help="a">x</DashboardPanel>)).not.toContain("<details");
  });
});

describe("DashboardSkeleton", () => {
  it("announces itself as busy with the given label", () => {
    const out = renderToStaticMarkup(<DashboardSkeleton label="Đang tải báo cáo…" />);
    expect(out).toContain('role="status"');
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Đang tải báo cáo…");
  });
});
