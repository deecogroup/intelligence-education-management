// Promotion usage report (issue #166): pure model. The service reads grouped aggregates; this builds the rows
// (one per month and branch, plus a combined row per month when there is more than one branch) and the range
// totals from them, so the cards, the charts, the folded tables and the Excel file all read the same figures.

/** The kinds of discount line (issue #166 AC1): a promotion line splits by the promotion's kind. */
export const DISCOUNT_TYPES = ["promotion", "sibling", "early_renewal", "voucher", "manual"] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

/** The steps of the referral funnel. A referral is counted in the month it was recorded, in every step it has reached. */
export const REFERRAL_STEPS = ["recorded", "enrolled", "rewarded"] as const;
export type ReferralStep = (typeof REFERRAL_STEPS)[number];

export type DiscountGroup = { branchId: string; month: string; type: DiscountType; count: number; amountVnd: number };
export type ReferralGroup = { branchId: string; month: string; recorded: number; enrolled: number; rewarded: number; rewardValueVnd: number };
export type PromotionUse = { promotionId: string | null; name: string | null; kind: DiscountType; timesUsed: number; amountVnd: number };

export type PromotionFigures = {
  discountVnd: number;
  discountCount: number;
  byTypeVnd: Record<DiscountType, number>;
  byTypeCount: Record<DiscountType, number>;
  recorded: number;
  enrolled: number;
  rewarded: number;
  rewardValueVnd: number;
};
export type PromotionRow = PromotionFigures & { month: string; branchId: string | null; branchName: string };

const typeRecord = (): Record<DiscountType, number> => ({ promotion: 0, sibling: 0, early_renewal: 0, voucher: 0, manual: 0 });
export const emptyFigures = (): PromotionFigures => ({ discountVnd: 0, discountCount: 0, byTypeVnd: typeRecord(), byTypeCount: typeRecord(), recorded: 0, enrolled: 0, rewarded: 0, rewardValueVnd: 0 });

function add(into: PromotionFigures, d: DiscountGroup | null, r: ReferralGroup | null) {
  if (d) {
    into.discountVnd += d.amountVnd;
    into.discountCount += d.count;
    into.byTypeVnd[d.type] += d.amountVnd;
    into.byTypeCount[d.type] += d.count;
  }
  if (r) {
    into.recorded += r.recorded;
    into.enrolled += r.enrolled;
    into.rewarded += r.rewarded;
    into.rewardValueVnd += r.rewardValueVnd;
  }
}

export type PromotionModel = { rows: PromotionRow[]; total: PromotionFigures };

/** Rows for every month and branch (zeros when nothing happened), the combined row after a month's branches when there are several, and the grand total. */
export function buildPromotionModel(q: { months: readonly string[]; branches: readonly { id: string; name: string }[]; discounts: readonly DiscountGroup[]; referrals: readonly ReferralGroup[] }): PromotionModel {
  const rows: PromotionRow[] = [];
  const total = emptyFigures();
  for (const month of q.months) {
    const combined = emptyFigures();
    for (const b of q.branches) {
      const f = emptyFigures();
      for (const d of q.discounts) if (d.month === month && d.branchId === b.id) add(f, d, null);
      for (const r of q.referrals) if (r.month === month && r.branchId === b.id) add(f, null, r);
      rows.push({ ...f, month, branchId: b.id, branchName: b.name });
      mergeInto(combined, f);
    }
    if (q.branches.length > 1) rows.push({ ...combined, month, branchId: null, branchName: "" });
    mergeInto(total, combined);
  }
  return { rows, total };
}

function mergeInto(a: PromotionFigures, b: PromotionFigures) {
  a.discountVnd += b.discountVnd;
  a.discountCount += b.discountCount;
  a.recorded += b.recorded;
  a.enrolled += b.enrolled;
  a.rewarded += b.rewarded;
  a.rewardValueVnd += b.rewardValueVnd;
  for (const t of DISCOUNT_TYPES) {
    a.byTypeVnd[t] += b.byTypeVnd[t];
    a.byTypeCount[t] += b.byTypeCount[t];
  }
}

/** The type a discount line belongs to: a manual line first, then a voucher, then the promotion's kind (an unreadable promotion counts as a plain one). */
export function classifyDiscount(line: { discountRequestId: string | null; voucherId: string | null; promotionKind: string | null }): DiscountType {
  if (line.discountRequestId) return "manual";
  if (line.voucherId) return "voucher";
  return line.promotionKind === "sibling" || line.promotionKind === "early_renewal" ? line.promotionKind : "promotion";
}

export { mergeInto as mergeFigures };
