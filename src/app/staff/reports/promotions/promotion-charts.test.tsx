import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { buildPromotionModel } from "@/features/promotion-reports/model";
import { PromotionCharts } from "./promotion-charts";
import { PromotionTables } from "./promotion-tables";

// Issue #166 AC6, AC7: the charts, cards and folded tables read the same rows; a bar, card or row with a value opens the rows
// behind it; money is compact on charts and full in accessible names and the table; a single branch has no branch comparison.
const B1 = "00000000-0000-4000-8000-000000000001";
const B2 = "00000000-0000-4000-8000-000000000002";
const PROMO = "00000000-0000-4000-8000-0000000000aa";
const branches = [
  { id: B1, name: "Chi nhánh A (mẫu)" },
  { id: B2, name: "Chi nhánh B (mẫu)" },
];
const model = buildPromotionModel({
  months: ["2026-05", "2026-06"],
  branches,
  discounts: [
    { branchId: B1, month: "2026-05", type: "promotion", count: 2, amountVnd: 1_250_000 },
    { branchId: B2, month: "2026-06", type: "manual", count: 1, amountVnd: 300_000 },
  ],
  referrals: [{ branchId: B1, month: "2026-05", recorded: 3, enrolled: 2, rewarded: 1, rewardValueVnd: 100_000 }],
});
const promotions = [{ promotionId: PROMO, name: "Ưu đãi mẫu", kind: "promotion" as const, timesUsed: 2, amountVnd: 1_250_000 }];

function render(opts: { showBranch: boolean; branchList?: typeof branches }) {
  const bs = opts.branchList ?? branches;
  const m = opts.showBranch ? model : buildPromotionModel({ months: ["2026-05", "2026-06"], branches: [bs[0]], discounts: [{ branchId: B1, month: "2026-05", type: "promotion", count: 2, amountVnd: 1_250_000 }], referrals: [] });
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      <PromotionCharts
        rows={m.rows}
        total={m.total}
        previous={{ ...m.total, discountVnd: 1_000_000 }}
        promotions={promotions}
        branches={opts.showBranch ? bs : [bs[0]]}
        showBranch={opts.showBranch}
        view={{ branchId: null, from: "2026-05", to: "2026-06" }}
        currentMonth="2026-06"
        tableOpen={false}
        tableHref="#promo-data"
        tables={<PromotionTables rows={m.rows} total={m.total} promotions={promotions} currentMonth="2026-06" />}
      />
    </NextIntlClientProvider>,
  );
}
const has = (html: string, id: string) => html.includes(`data-testid="${id}"`);

describe("PromotionCharts", () => {
  const html = render({ showBranch: true });
  it("has the cards, both trends, the breakdowns and the folded table", () => {
    for (const id of ["promo-totals", "promo-trend", "promo-referral-trend", "promo-types", "promo-funnel", "promo-used", "promo-amount", "promo-chart-branches", "promo-data"]) expect(has(html, id), id).toBe(true);
  });
  it("shows the money card compact on the tile and in full in its screen-reader text, with the change", () => {
    expect(html).toContain("1,6 triệu");
    expect(html).toContain("Giảm giá: 1.550.000");
    expect(html).toContain("Tăng");
  });
  it("opens the rows behind a month, a type, a funnel step, a promotion and a card; a month without a value is not a link", () => {
    expect(html).toContain("/staff/reports/promotions?from=2026-05&amp;to=2026-05#promo-detail-discounts");
    expect(html).toContain("type=promotion#promo-detail-discounts");
    expect(html).toContain("ref=enrolled#promo-detail-referrals");
    expect(html).toContain(`promotion=${PROMO}#promo-detail-discounts`);
    expect(html).toContain(`branch=${B1}`);
    expect(html).toMatch(/<a[^>]*data-testid="promo-month-2026-05"/);
  });
  it("names every month with its full amounts, marks the unfinished month and keeps at most three lines", () => {
    expect(html).toContain("Tháng 5/2026: Ưu đãi chung 1.250.000");
    expect(html).toContain("Tháng hiện tại chưa kết thúc");
    expect(html).toContain('data-testid="promo-chart-legend"');
    expect((html.match(/data-testid="promo-chart-legend"[\s\S]*?<\/ul>/)?.[0].match(/<li[ >]/g) ?? []).length).toBeLessThanOrEqual(3);
  });
  it("keeps the standard type label and the referral counting note in the panel help", () => {
    expect(html).toContain("Ưu đãi chung là các ưu đãi áp dụng khi ghi danh");
    expect(html).toContain("Tính theo tháng ghi nhận giới thiệu");
  });
  it("the folded table holds the same totals to the đồng", () => {
    expect(html).toContain("1.550.000");
    expect(html).toContain("Tổng cộng");
  });
  it("one branch: no branch comparison", () => {
    const one = render({ showBranch: false });
    expect(has(one, "promo-chart-branches")).toBe(false);
    expect(one).not.toContain(B2);
    expect(one).not.toContain("Chi nhánh B (mẫu)");
  });
});
