import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { monthlyFigures, trendMonths, type TrendView } from "@/features/sales-dashboard/trend";
import type { BranchDashboard, LeaderboardEntry, PersonFigures, SalesDashboard, SalesTrend } from "@/features/sales-dashboard/types";
import { LeaderboardList } from "./charts";
import { SalesDashboardBody } from "./dashboard-body";
import { MonthlyTable } from "./tables";

// States the seed cannot be made to show without changing shared data (#324, #388): months without a target, the unfinished
// current month, a leaderboard for sales (no amount), a branch without a target, one month with no sparkline, and that a
// salesperson's page holds no colleague's id anywhere (React keys and flight data included).
const B = "00000000-0000-4000-8000-000000000001";
const B2 = "00000000-0000-4000-8000-000000000002";
const COLLEAGUE = "00000000-0000-4000-8000-0000000000c1";
const view: TrendView = { month: "2026-12", count: 6, currentMonth: "2026-12", branchId: null, salesUserId: null };
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  );
const wrapPlain = (node: React.ReactNode) => wrap(node).replaceAll("\u00a0", " ");
const row = (month: string, branchId: string, salesUserId: string, revenue: number, enrolments: number, commission: number) => ({
  month,
  branchId,
  salesUserId,
  newEnrolments: enrolments,
  renewalEnrolments: 0,
  newRevenueVnd: revenue,
  renewalRevenueVnd: 0,
  commissionVnd: commission,
});
// Twelve months are read for a period of six: the earlier six are the previous period.
const trend: SalesTrend = {
  months: trendMonths("2026-12", 12),
  rows: [row("2026-05", B, "u", 1_000_000, 1, 100_000), row("2026-11", B, "u", 3_100_000, 1, 310_000), row("2026-12", B, "u", 1_234_567, 2, 123_456), row("2026-12", B2, "u2", 2_000_000, 1, 200_000)],
  targets: [{ month: "2026-12", branchId: B, salesUserId: "u", revenueTargetVnd: 5_000_000, enrolmentTarget: 4 }],
};
const person = (id: string, name: string): PersonFigures => ({
  salesUserId: id,
  salesName: name,
  current: true,
  revenueVnd: 1_234_567,
  revenueTargetVnd: 5_000_000,
  enrolments: 2,
  enrolmentTarget: 4,
  byKind: { new: { enrolments: 2, revenueVnd: 1_234_567 }, renewal: { enrolments: 0, revenueVnd: 0 } },
  pipeline: [],
  conversion: [],
  rank: 1,
});
const branch = (id: string, name: string, people: PersonFigures[], leaderboard: LeaderboardEntry[], manager: boolean): BranchDashboard => ({
  branchId: id,
  branchName: name,
  total: manager
    ? { revenueVnd: 1_234_567, revenueTargetVnd: 5_000_000, enrolments: 2, enrolmentTarget: 4, byKind: people[0].byKind, pipeline: [], conversion: [], unassignedPipeline: [], unassignedConversion: [] }
    : null,
  people,
  leaderboard,
});
const data = (branches: BranchDashboard[]): SalesDashboard => ({ month: "2026-12", enrolmentCounts: "new_and_renewal", pendingCount: 0, branches });
const board = (own: boolean): LeaderboardEntry[] => [
  { salesUserId: own ? null : COLLEAGUE, salesName: "Người Khác (mẫu)", rank: 1, isMe: false, revenueVnd: own ? null : 9_000_000 },
  { salesUserId: "u", salesName: "Tôi (mẫu)", rank: 2, isMe: true, revenueVnd: own ? null : 1_234_567 },
];
const manager = data([branch(B, "Chi nhánh A (mẫu)", [person("u", "Tôi (mẫu)")], board(false), true), branch(B2, "Chi nhánh B (mẫu)", [person("u2", "Hai (mẫu)")], board(false), true)]);
const sales = data([branch(B, "Chi nhánh A (mẫu)", [person("u", "Tôi (mẫu)")], board(true), false)]);
// formatVnd puts a no-break space before the sign: compare with plain spaces.
const body = (d: SalesDashboard, isSales: boolean, v: TrendView = view) => wrapPlain(<SalesDashboardBody isSales={isSales} data={d} trend={trend} view={v} focus={null} canSetTargets={new Map([[B, true]])} />);

describe("SalesDashboardBody tiles", () => {
  const out = body(sales, true);
  it("has the four tiles, in order, with the commission tile named for the salesperson", () => {
    for (const id of ["sd-revenue", "sd-enrolments", "sd-progress", "sd-commission"]) expect(out).toContain(`data-testid="${id}"`);
    expect(out.indexOf('data-testid="sd-revenue"')).toBeLessThan(out.indexOf('data-testid="sd-commission"'));
    expect(out).toContain("Hoa hồng của tôi");
    expect(body(manager, false)).not.toContain("Hoa hồng của tôi");
  });
  it("adds the months of the period, keeps the full amount for screen readers and the previous period for the change", () => {
    // Period Jul to Dec: 3.100.000 + 1.234.567 = 4.334.567; the previous period (Jan to Jun) holds 1.000.000.
    expect(out).toContain("4.334.567");
    expect(out).toContain("Tăng 3.334.567 ₫ (333%) so với kỳ trước");
  });
  it("keeps the progress bar, counting only months that have a target", () => {
    expect(out).toContain('role="progressbar"');
    // 1.234.567 of 5.000.000 in December (the only month with a target): 24%.
    expect(out).toContain("24%");
    expect(out).toContain("Chỉ tiêu: 5.000.000");
  });
  it("marks the unfinished month on the flow tiles and the commission as provisional", () => {
    expect(out.match(/Tạm tính/g)!.length).toBeGreaterThanOrEqual(3);
    expect(body(sales, true, { ...view, month: "2026-11", currentMonth: "2026-12" }).match(/Tạm tính/g)!.length).toBe(1);
  });
  it("has a sparkline over the months, none for a one-month period", () => {
    expect(out).toContain('data-testid="sd-revenue-spark"');
    expect(body(sales, true, { ...view, count: 1 })).not.toContain("sd-revenue-spark");
  });
  it("offers the set-target link only to managers and only without a target", () => {
    const none: SalesTrend = { ...trend, targets: [] };
    const render = (isSales: boolean) => wrap(<SalesDashboardBody isSales={isSales} data={isSales ? sales : manager} trend={none} view={view} focus={null} canSetTargets={new Map([[B, !isSales]])} />);
    expect(render(false)).toContain('href="/staff/commission/targets"');
    expect(render(true)).not.toContain("/staff/commission/targets");
    expect(render(true)).toContain("Chưa đặt chỉ tiêu");
  });
});

describe("SalesDashboardBody trend", () => {
  const out = body(sales, true);
  it("draws the dashed target only in months that have one (never zero)", () => {
    expect(out).toContain('data-testid="sd-bar-revenueTarget-2026-12"');
    expect(out).not.toContain('data-testid="sd-bar-revenueTarget-2026-11"');
    expect(out).toContain("border-dashed");
  });
  it("marks the unfinished month by pattern, word and name, links earlier months to that month alone", () => {
    expect(out).toContain('data-provisional="true"');
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out).toContain("Tháng 12/2026, Doanh số: 1.234.567 ₫, Chỉ tiêu doanh số: 5.000.000 ₫");
    expect(out).toContain("month=2026-11&amp;months=1");
  });
  it("keeps the target explanation in the panel help and shows six months for a one-month period", () => {
    expect(out).toContain("Đường nét đứt là Chỉ tiêu doanh số");
    expect((body(sales, true, { ...view, count: 1 }).match(/data-testid="sd-bar-revenue-/g) ?? []).length).toBe(6);
  });
  it("draws no trend panel with no figure and no target at all", () => {
    const empty: SalesTrend = { months: trend.months, rows: [], targets: [] };
    expect(wrap(<SalesDashboardBody isSales data={sales} trend={empty} view={view} focus={null} canSetTargets={new Map()} />)).not.toContain('data-testid="sd-trend"');
  });
});

describe("SalesDashboardBody panels and permissions", () => {
  it("compares branches only for a manager with more than one branch, ranked with the share", () => {
    const out = body(manager, false);
    expect(out).toContain('data-testid="sd-compare"');
    expect(out).toContain("Theo chi nhánh");
    expect(out.indexOf("sd-bar-branch-revenue-" + B)).toBeLessThan(out.indexOf("sd-bar-branch-revenue-" + B2)); // 4,3 triệu before 2 triệu
    expect(body(sales, true)).not.toContain("sd-compare");
    expect(body(data([manager.branches[0]]), false)).not.toContain("sd-compare");
  });
  it("gives sales ranks and names, no amount of another person, no colleague id, no person link", () => {
    const out = body(sales, true);
    expect(out).toContain("Hạng 1 · Người Khác (mẫu)");
    expect(out).toContain("Hạng 2 · Tôi (mẫu) (Bạn)");
    for (const secret of [COLLEAGUE, "9.000.000", "9000000", "salesUserId=", "sd-team-table", "u2"]) expect(out, secret).not.toContain(secret);
  });
  it("gives a manager the amounts, the person links and the team table", () => {
    const out = body(manager, false);
    expect(out).toContain("9.000.000");
    expect(out).toContain(`salesUserId=${COLLEAGUE}`);
    expect(out).toContain('data-testid="sd-team-table"');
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

describe("MonthlyTable", () => {
  it("equals the chart figures to the đồng and leaves a missing target as a dash", () => {
    const figures = monthlyFigures(trend, { branchId: B, salesUserId: null }, "new_and_renewal");
    const out = wrap(<MonthlyTable figures={figures} currentMonth="2026-12" tid="t" />);
    expect(out).toContain("1.234.567");
    expect(out).toContain("3.100.000");
    expect(out).toContain("5.000.000");
    expect(out).toContain("Tháng hiện tại chưa kết thúc");
    expect(out.match(/—/g)!.length).toBeGreaterThanOrEqual(6);
  });
});
