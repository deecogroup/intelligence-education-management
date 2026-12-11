import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { buildMoneyOverview, type OwnerMoneyOverview } from "@/features/owner-overview/money-model";
import { moneyMonths } from "@/features/owner-overview/money-params";
import { MoneyView } from "./money-view";

// Issue #156: no data shows the empty state and no charts (the seed has no empty tenant or branch). The same
// component is rendered with figures to check the provisional marking, the plain-text discount and the comparison.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const MONTHS = moneyMonths("2026-12");
const zeroTotals = { lineCount: 0, noPriceCount: 0, earnedInPeriodVnd: 0, earnedToDateVnd: 0, paidVnd: 0, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 0 };
const build = (branchIds: string[]): OwnerMoneyOverview =>
  buildMoneyOverview({
    month: "2026-12",
    currentMonth: "2026-12",
    branches: branchIds.map((id) => ({ id, name: id === A ? "Chi nhánh A" : "Chi nhánh B" })),
    earned: MONTHS.map((m) => ({ month: m, from: "", to: "", rounding: "none" as never, lines: [], totals: zeroTotals, byBranch: {} })),
    flows: { cash: { rows: [], total: {} as never }, discounts: { from: MONTHS[0], to: "2026-12", cells: [] }, overdue: [] },
  });

const render = (o: OwnerMoneyOverview) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi}>
      <MoneyView overview={o} view={{ branchId: null, month: "2026-12", hide: [] }} today="11/12/2026" />
    </NextIntlClientProvider>,
  );

describe("MoneyView", () => {
  it("shows the empty state and no dashboard parts when there is nothing", () => {
    const html = render(build([A, B]));
    expect(html).toContain("Chưa có số liệu");
    for (const id of ["money-cards", "money-trend", "money-chart-trend", "money-overdue", "money-adjustments", "money-chart-branches", "money-data"]) expect(html).not.toContain(id);
  });

  it("shows the empty state for a user with no branch", () => {
    expect(render(build([]))).toContain("Chưa có số liệu");
  });

  it("with figures: five tiles with chips, the trend, the current month marked provisional, a plain-text discount", () => {
    const o = build([A, B]);
    o.months[11].total = { earnedVnd: 4_000_000, collectedVnd: 3_000_000, receivedNotEarnedVnd: 100, outstandingVnd: 100, refundVnd: 100, discountVnd: 400 };
    o.months[12].total = { earnedVnd: 5_000_000, collectedVnd: 4_000_000, receivedNotEarnedVnd: 100, outstandingVnd: 200, refundVnd: 300, discountVnd: 400 };
    o.months[12].byBranch[A] = { ...o.months[12].total };
    o.months[12].byBranch[B] = { earnedVnd: 0, collectedVnd: 0, receivedNotEarnedVnd: 0, outstandingVnd: 0, refundVnd: 0, discountVnd: 0 };
    const html = render(o);
    for (const k of ["earned", "collected", "receivedNotEarned", "outstanding", "overdue"]) expect(html).toContain(`data-testid="money-kpi-${k}"`);
    for (const k of ["refund", "discount"]) expect(html).toContain(`data-testid="money-kpi-${k}"`);
    expect(html).toContain('data-testid="money-chart-trend"');
    expect(html).toContain("Tạm tính");
    expect(html).toContain("Tháng hiện tại chưa kết thúc");
    expect(html).toContain('data-testid="money-chart-branches"');
    // Earned rose against last month: a green chip with a plain +25%; outstanding rose: red. Short labels carry the long glossary label in the accessible name.
    expect(html).toMatch(/data-testid="money-kpi-earned-delta"[^>]*data-direction="up"/);
    expect(html).toContain("+25%");
    expect(html).toContain("Doanh thu đã ghi nhận: 5.000.000");
    expect(html).toMatch(/bg-success\/10[^"]*"[^>]*data-testid="money-kpi-earned-delta"/);
    expect(html).toMatch(/bg-destructive\/10[^"]*"[^>]*data-testid="money-kpi-outstanding-delta"/);
    // The discount has a figure and no link; earned has a tile that is one link.
    expect(html).toMatch(/<div[^>]*data-testid="money-kpi-discount"/);
    expect(html).toMatch(/<a [^>]*data-testid="money-kpi-earned"/);
    expect(html).toContain("Không có khoản quá hạn.");
    // No restating captions or intro paragraph.
    expect(html).not.toContain("Chọn tên trong chú thích");
  });

  it("with one branch there is no branch comparison", () => {
    const o = build([A]);
    o.months[12].total.earnedVnd = 10;
    expect(render(o)).not.toContain("money-chart-branches");
  });
});
