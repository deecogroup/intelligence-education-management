import { describe, expect, it } from "vitest";
import { buildPromotionModel, classifyDiscount, DISCOUNT_TYPES } from "./model";

const branches = [
  { id: "b1", name: "Cơ sở 1 (mẫu)" },
  { id: "b2", name: "Cơ sở 2 (mẫu)" },
];

describe("buildPromotionModel", () => {
  const model = buildPromotionModel({
    months: ["2026-01", "2026-02"],
    branches,
    discounts: [
      { branchId: "b1", month: "2026-01", type: "promotion", count: 2, amountVnd: 400_000 },
      { branchId: "b1", month: "2026-01", type: "voucher", count: 1, amountVnd: 100_000 },
      { branchId: "b2", month: "2026-01", type: "sibling", count: 1, amountVnd: 150_000 },
      { branchId: "b2", month: "2026-02", type: "manual", count: 1, amountVnd: 250_000 },
    ],
    referrals: [
      { branchId: "b1", month: "2026-01", recorded: 3, enrolled: 2, rewarded: 1, rewardValueVnd: 300_000 },
      { branchId: "b2", month: "2026-02", recorded: 1, enrolled: 0, rewarded: 0, rewardValueVnd: 0 },
    ],
  });
  it("has a row per month and branch plus a combined row per month", () => {
    expect(model.rows.map((r) => `${r.month}/${r.branchId}`)).toEqual(["2026-01/b1", "2026-01/b2", "2026-01/null", "2026-02/b1", "2026-02/b2", "2026-02/null"]);
  });
  it("splits a month and branch by type, in integer VND", () => {
    const r = model.rows[0];
    expect(r.byTypeVnd).toEqual({ promotion: 400_000, sibling: 0, early_renewal: 0, voucher: 100_000, manual: 0 });
    expect(r.discountVnd).toBe(500_000);
    expect(r.discountCount).toBe(3);
  });
  it("the combined row and the total equal the sum of the branch rows, type by type", () => {
    const combined = model.rows[2];
    expect(combined.discountVnd).toBe(650_000);
    expect(combined.recorded).toBe(3);
    expect(model.total.discountVnd).toBe(900_000);
    expect(model.total.discountCount).toBe(5);
    expect(DISCOUNT_TYPES.reduce((n, t) => n + model.total.byTypeVnd[t], 0)).toBe(model.total.discountVnd);
    expect(model.total).toMatchObject({ recorded: 4, enrolled: 2, rewarded: 1, rewardValueVnd: 300_000 });
  });
  it("with one branch there is no combined row", () => {
    const one = buildPromotionModel({ months: ["2026-01"], branches: [branches[0]], discounts: [], referrals: [] });
    expect(one.rows).toHaveLength(1);
    expect(one.total.discountVnd).toBe(0);
  });
});

describe("classifyDiscount", () => {
  it("a manual line first, then a voucher, then the promotion's kind", () => {
    expect(classifyDiscount({ discountRequestId: "r", voucherId: null, promotionKind: null })).toBe("manual");
    expect(classifyDiscount({ discountRequestId: null, voucherId: "v", promotionKind: null })).toBe("voucher");
    expect(classifyDiscount({ discountRequestId: null, voucherId: null, promotionKind: "sibling" })).toBe("sibling");
    expect(classifyDiscount({ discountRequestId: null, voucherId: null, promotionKind: "early_renewal" })).toBe("early_renewal");
    expect(classifyDiscount({ discountRequestId: null, voucherId: null, promotionKind: "standard" })).toBe("promotion");
    expect(classifyDiscount({ discountRequestId: null, voucherId: null, promotionKind: null })).toBe("promotion");
  });
});
