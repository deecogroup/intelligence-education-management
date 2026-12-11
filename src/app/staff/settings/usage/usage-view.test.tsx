import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { shapeUsage } from "@/features/usage/summary";
import { UsageView } from "./usage-view";

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  ).replace(/ /g, " ");

const B1 = { id: "b1", code: "CS1", name: "Chi nhánh Một" };
const B2 = { id: "b2", code: "CS2", name: "Chi nhánh Hai" };

describe("Settings → Usage view", () => {
  it("empty state when nothing was counted yet, with no raw message keys", () => {
    const html = wrap(<UsageView summary={shapeUsage({ currentMonth: "2026-12", branches: [B1], stored: [], lastCalculatedAt: null })} timeZone="Asia/Ho_Chi_Minh" />);
    expect(html).toContain("Chưa có số liệu");
    expect(html).not.toContain("data-testid=\"usage-chart\"");
    expect(html).not.toMatch(/\busage\.[a-z]\w*(\.\w+)*/);
  });

  const summary = shapeUsage({
    currentMonth: "2026-12",
    branches: [B1, B2],
    stored: [
      { month: "2026-12", branchId: "b1", count: 30 },
      { month: "2026-12", branchId: "b2", count: 12 },
      { month: "2026-11", branchId: "b1", count: 25 },
    ],
    lastCalculatedAt: new Date("2026-12-10T18:15:00Z"),
  });
  const html = wrap(<UsageView summary={summary} timeZone="Asia/Ho_Chi_Minh" />);

  it("shows this month's total and the change against last month", () => {
    expect(html).toContain('data-value="42"');
    expect(html).toContain("+17 (+68%) so với tháng trước");
  });
  it("marks the current month provisional on the chart, the legend and the table, and keeps full figures in names", () => {
    expect(html).toContain('data-testid="usage-bar-CS1-2026-12"');
    expect(html).toContain('data-provisional="true"');
    expect(html).toContain("Tháng hiện tại chưa kết thúc");
    expect(html).toContain("Tháng 12/2026, Chi nhánh Một: 30 học viên. Tháng hiện tại chưa kết thúc");
    expect(html).toContain("Tháng 11/2026, Chi nhánh Hai: 0 học viên");
  });
  it("has one series per branch with its code as the direct label, and a folded table with the totals", () => {
    expect(html).toContain('data-testid="usage-legend-CS1"');
    expect(html).toContain('data-testid="usage-legend-CS2"');
    expect(html).toContain('data-testid="usage-data"');
    expect(html).toContain('data-testid="usage-row-2026-12"');
    expect(html).toContain(">42<");
  });
});
