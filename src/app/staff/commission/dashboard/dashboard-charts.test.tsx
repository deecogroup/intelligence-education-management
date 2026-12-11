import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { monthlyFigures, trendMonths, type TrendView } from "@/features/sales-dashboard/trend";
import type { LeaderboardEntry, SalesTrend } from "@/features/sales-dashboard/types";
import { BranchCompare, LeaderboardList, TrendCharts } from "./charts";
import { MonthlyTable } from "./tables";

// States the seed cannot be made to show without changing shared data (#324): months without a target, the unfinished
// current month, a leaderboard for sales (no amount), a branch without a target, a negative revenue.
const B = "00000000-0000-4000-8000-000000000001";
const view: TrendView = { month: "2026-12", currentMonth: "2026-12", branchId: null, salesUserId: null, hide: [] };
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  );
const trend: SalesTrend = {
  months: trendMonths("2026-12"),
  rows: [
    { month: "2026-11", branchId: B, salesUserId: "u", newEnrolments: 1, renewalEnrolments: 0, newRevenueVnd: 3_100_000, renewalRevenueVnd: 0 },
    { month: "2026-12", branchId: B, salesUserId: "u", newEnrolments: 2, renewalEnrolments: 0, newRevenueVnd: 1_234_567, renewalRevenueVnd: 0 },
  ],
  targets: [{ month: "2026-12", branchId: B, salesUserId: null, revenueTargetVnd: 5_000_000, enrolmentTarget: null }],
};
const figures = monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal");

describe("TrendCharts", () => {
  const out = wrap(<TrendCharts figures={figures} view={view} tid="t" />);
  it("draws a target bar only in months that have a target (never zero)", () => {
    expect(out).toContain('data-testid="sd-bar-revenueTarget-2026-12-t"');
    expect(out).not.toContain('data-testid="sd-bar-revenueTarget-2026-11-t"');
    expect(out).not.toContain('data-testid="sd-bar-enrolmentTarget-');
  });
  it("marks the unfinished month with its pattern, outline, label and legend item", () => {
    expect(out).toContain('data-provisional="true"');
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out).toContain('data-testid="sd-legend-open-revenue-t"');
    expect(out.match(/data-provisional="true"/g)!.length).toBe(2); // the revenue and the enrolment bar of December
  });
  it("keeps full amounts in accessible names and links earlier months, not the one shown", () => {
    expect(out).toContain("Tháng 12/2026, Doanh số: 1.234.567");
    expect(out).toContain("Tháng 12/2026, Chỉ tiêu doanh số: 5.000.000");
    expect(out).toContain("month=2026-11");
    expect(out).not.toMatch(/href="[^"]*month=2026-12[^"]*"[^>]*data-testid="sd-bar-revenue-2026-12/);
  });
  it("hides a target series through the legend link and drops its bars and no actual series can be hidden", () => {
    const hidden = wrap(<TrendCharts figures={figures} view={{ ...view, hide: ["revenueTarget"] }} tid="t" />);
    expect(hidden).not.toContain("sd-bar-revenueTarget-");
    expect(hidden).toContain('data-state="hidden"');
    expect(out).toContain("hide=revenueTarget");
    expect(out).not.toContain("hide=revenue,");
    expect(out).not.toMatch(/sd-legend-revenue-t"[^>]*href/);
  });
  it("draws nothing for a branch with no figure and no target", () => {
    const empty = monthlyFigures({ months: trend.months, rows: [], targets: [] }, { branchId: B, salesUserId: null }, "new_only");
    expect(wrap(<TrendCharts figures={empty} view={view} tid="t" />)).toBe("");
  });
});

describe("LeaderboardList", () => {
  const entries = (amounts: (number | null)[]): LeaderboardEntry[] => amounts.map((a, i) => ({ salesUserId: `u${i}`, salesName: `Người ${i + 1}`, rank: i + 1, isMe: i === 1, revenueVnd: a }));
  it("shows a salesperson ranks and names without any amount, bar length or link, and marks the own row", () => {
    const out = wrap(<LeaderboardList entries={entries([null, null])} showAmounts={false} branchId={B} view={view} testId="lb" />);
    expect(out).toContain("Hạng 1 · Người 1");
    expect(out).toContain("Hạng 2 · Người 2 (Bạn)");
    expect(out).toContain('aria-current="true"');
    expect(out).toContain('data-highlight="true"');
    expect(out).not.toContain("₫");
    expect(out).not.toContain("<a ");
    expect(out).not.toContain("Xem số liệu");
    expect(out).not.toMatch(/--bar:[1-9]/);
  });
  it("shows a manager the amounts, full in the name and compact in the label, and links people with an amount", () => {
    const out = wrap(<LeaderboardList entries={entries([12_500_000, 0])} showAmounts branchId={B} view={view} testId="lb" />);
    expect(out).toContain("12,5 triệu");
    expect(out).toContain("Hạng 1, Người 1: 12.500.000");
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain("salesUserId=u0");
  });
});

describe("BranchCompare", () => {
  const branches = [
    { id: "a", name: "Chi nhánh A (mẫu)", revenueVnd: 8_000_000, revenueTargetVnd: 10_000_000 },
    { id: "b", name: "Chi nhánh B (mẫu)", revenueVnd: 0, revenueTargetVnd: null },
  ];
  const out = wrap(<BranchCompare branches={branches} view={view} />);
  it("puts a target bar only on a branch that has one, and never links a zero", () => {
    expect(out).toContain('data-testid="sd-bar-branch-revenueTarget-a"');
    expect(out).not.toContain('data-testid="sd-bar-branch-revenueTarget-b"');
    expect(out).toContain("branch=a");
    expect(out).not.toContain("branch=b");
  });
});

describe("MonthlyTable", () => {
  it("equals the chart figures to the đồng and leaves a missing target as a dash", () => {
    const out = wrap(<MonthlyTable figures={figures} currentMonth="2026-12" tid="t" />);
    expect(out).toContain("1.234.567");
    expect(out).toContain("3.100.000");
    expect(out).toContain("5.000.000");
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out.match(/—/g)!.length).toBeGreaterThanOrEqual(6);
  });
});
