import { describe, expect, it } from "vitest";
import { branchGroups, monthlyGroups, pickTrendSeries, promotionCards, promotionDrillHref, rankPromotions, sharePercent } from "./chart";
import { buildPromotionModel, emptyFigures, mergeFigures } from "./model";
import { DISCOUNT_TYPE_SERIES, PROMOTION_CARDS, REFERRAL_SERIES } from "./series";

const model = buildPromotionModel({
  months: ["2026-01", "2026-02"],
  branches: [
    { id: "b1", name: "A" },
    { id: "b2", name: "B" },
  ],
  discounts: [
    { branchId: "b1", month: "2026-01", type: "promotion", count: 1, amountVnd: 300_000 },
    { branchId: "b2", month: "2026-02", type: "voucher", count: 2, amountVnd: 200_000 },
  ],
  referrals: [{ branchId: "b1", month: "2026-02", recorded: 2, enrolled: 1, rewarded: 1, rewardValueVnd: 100_000 }],
});

describe("monthly and branch groups", () => {
  it("sum the branch rows only (never the combined row twice) and match the totals", () => {
    const months = monthlyGroups(["2026-01", "2026-02"], model.rows, emptyFigures, mergeFigures);
    expect(months.map((g) => g.figures.discountVnd)).toEqual([300_000, 200_000]);
    expect(months.reduce((n, g) => n + g.figures.discountVnd, 0)).toBe(model.total.discountVnd);
    expect(DISCOUNT_TYPE_SERIES.map((s) => s.value(months[1].figures))).toEqual([0, 0, 0, 200_000, 0]);
    expect(REFERRAL_SERIES.map((s) => s.value(months[1].figures))).toEqual([2, 1, 1]);
    const branches = branchGroups([{ id: "b1" }, { id: "b2" }], model.rows, emptyFigures, mergeFigures);
    expect(branches.map((g) => g.figures.discountVnd)).toEqual([300_000, 200_000]);
  });
  it("a month without rows is zeros", () => {
    expect(monthlyGroups(["2026-03"], model.rows, emptyFigures, mergeFigures)[0].figures.discountVnd).toBe(0);
  });
});

describe("cards", () => {
  it("one per registry card with the change against the previous period", () => {
    const prev = emptyFigures();
    prev.discountVnd = 250_000;
    const cards = promotionCards(model.total, prev);
    expect(cards.map((c) => c.card.key)).toEqual(PROMOTION_CARDS.map((c) => c.key));
    const money = cards[0];
    expect(money.value).toBe(500_000);
    expect(money.change).toMatchObject({ current: 500_000, previous: 250_000, change: 250_000 });
    expect(cards[2].change.percent).toBeNull();
  });
});

describe("promotionDrillHref", () => {
  const view = { branchId: null, from: "2026-01", to: "2026-06" };
  it("opens the rows of a month, type, branch or promotion at the anchor of their list", () => {
    expect(promotionDrillHref("discounts", 5, view, { month: "2026-02", type: "sibling" })).toBe("/staff/reports/promotions?from=2026-02&to=2026-02&type=sibling#promo-detail-discounts");
    expect(promotionDrillHref("referrals", 1, view, { ref: "enrolled" })).toBe("/staff/reports/promotions?from=2026-01&to=2026-06&ref=enrolled#promo-detail-referrals");
    expect(promotionDrillHref("discounts", 1, view, { branchId: "b1" })).toContain("branch=b1");
    expect(promotionDrillHref("discounts", 1, { ...view, branchId: "b2" }, {})).toContain("branch=b2");
  });
  it("is not a link for zero or a negative value", () => {
    expect(promotionDrillHref("discounts", 0, view)).toBeNull();
    expect(promotionDrillHref("discounts", -1, view)).toBeNull();
  });
});

describe("rankPromotions", () => {
  const uses = [
    { promotionId: "a", name: "B", kind: "promotion" as const, timesUsed: 3, amountVnd: 300 },
    { promotionId: "b", name: "A", kind: "promotion" as const, timesUsed: 3, amountVnd: 900 },
    { promotionId: "c", name: "C", kind: "sibling" as const, timesUsed: 1, amountVnd: 100 },
    { promotionId: "d", name: "D", kind: "promotion" as const, timesUsed: 0, amountVnd: 0 },
  ];
  it("ranks by the measure, ties by name, folds the rest and skips zeros", () => {
    const r = rankPromotions(uses, "timesUsed", 2);
    expect(r.top.map((u) => u.promotionId)).toEqual(["b", "a"]);
    expect(r.rest).toEqual({ count: 1, value: 1 });
    expect(r.total).toBe(7);
    expect(rankPromotions(uses, "amountVnd", 5).top.map((u) => u.promotionId)).toEqual(["b", "a", "c"]);
  });
});

describe("sharePercent", () => {
  it("is null for a zero total", () => {
    expect(sharePercent(1, 0)).toBeNull();
    expect(sharePercent(1, 3)).toBe(33);
  });
});

describe("pickTrendSeries", () => {
  const g = (f: Partial<Record<(typeof DISCOUNT_TYPE_SERIES)[number]["key"], number>>) => {
    const figures = emptyFigures();
    for (const [k, v] of Object.entries(f)) figures.byTypeVnd[k as keyof typeof figures.byTypeVnd] = v;
    return { key: "m", figures };
  };
  it("keeps at most three series of similar size, the largest first by total, in registry order", () => {
    const { shown, dropped } = pickTrendSeries(DISCOUNT_TYPE_SERIES, [g({ promotion: 100, sibling: 90, voucher: 80, manual: 70, early_renewal: 60 })]);
    expect(shown.map((s) => s.key)).toEqual(["promotion", "sibling", "voucher"]);
    expect(dropped.map((s) => s.key)).toEqual(["early_renewal", "manual"]);
  });
  it("drops a series under a fifth of the largest peak", () => {
    const { shown, dropped } = pickTrendSeries(DISCOUNT_TYPE_SERIES, [g({ promotion: 1_000_000, manual: 150_000 })]);
    expect(shown.map((s) => s.key)).toEqual(["promotion"]);
    expect(dropped.map((s) => s.key)).toEqual(["manual"]);
  });
  it("nothing when all zero", () => {
    expect(pickTrendSeries(DISCOUNT_TYPE_SERIES, [g({})])).toEqual({ shown: [], dropped: [] });
  });
});
