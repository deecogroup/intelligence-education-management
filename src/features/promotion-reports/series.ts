// Promotion usage report (issue #166, docs/specs/reports.md section 6): the series registry. Cards, trend charts,
// legend and folded tables follow it. Discounts by type are the bars of the money trend (one measure per type;
// the first solid, the others with a distinct pattern: greyscale rule of section 9); the referral steps are the
// bars of the count trend. Money and counts never share a chart.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import { DISCOUNT_TYPES, REFERRAL_STEPS, type DiscountType, type PromotionFigures, type ReferralStep } from "./model";

export type TypeSeries = { key: DiscountType; color: ChartColor; pattern: ChartPattern; value: (f: PromotionFigures) => number; count: (f: PromotionFigures) => number };
const TYPE_STYLE: Record<DiscountType, { color: ChartColor; pattern: ChartPattern }> = {
  promotion: { color: "chart-1", pattern: "solid" },
  sibling: { color: "chart-2", pattern: "diagonal" },
  early_renewal: { color: "chart-3", pattern: "dots" },
  voucher: { color: "chart-4", pattern: "horizontal" },
  manual: { color: "chart-5", pattern: "cross" },
};
export const DISCOUNT_TYPE_SERIES: readonly TypeSeries[] = DISCOUNT_TYPES.map((key) => ({ key, ...TYPE_STYLE[key], value: (f) => f.byTypeVnd[key], count: (f) => f.byTypeCount[key] }));

export type ReferralSeries = { key: ReferralStep; color: ChartColor; pattern: ChartPattern; value: (f: PromotionFigures) => number };
const STEP_STYLE: Record<ReferralStep, { color: ChartColor; pattern: ChartPattern }> = {
  recorded: { color: "chart-1", pattern: "solid" },
  enrolled: { color: "chart-2", pattern: "diagonal" },
  rewarded: { color: "chart-3", pattern: "dots" },
};
export const REFERRAL_SERIES: readonly ReferralSeries[] = REFERRAL_STEPS.map((key) => ({ key, ...STEP_STYLE[key], value: (f) => f[key] }));

export type CardKey = "discountVnd" | "discountCount" | "recorded" | "enrolled" | "rewarded";
/** The figure cards, in order. `drill` is the list of the page the card opens (an anchor), never a dead link. */
export type PromotionCard = { key: CardKey; unit: "money" | "count"; value: (f: PromotionFigures) => number; moreIsBetter: boolean | null; drill: "discounts" | "referrals"; ref?: ReferralStep };
export const PROMOTION_CARDS: readonly PromotionCard[] = [
  { key: "discountVnd", unit: "money", value: (f) => f.discountVnd, moreIsBetter: null, drill: "discounts" },
  { key: "discountCount", unit: "count", value: (f) => f.discountCount, moreIsBetter: null, drill: "discounts" },
  { key: "recorded", unit: "count", value: (f) => f.recorded, moreIsBetter: true, drill: "referrals", ref: "recorded" },
  { key: "enrolled", unit: "count", value: (f) => f.enrolled, moreIsBetter: true, drill: "referrals", ref: "enrolled" },
  { key: "rewarded", unit: "count", value: (f) => f.rewarded, moreIsBetter: true, drill: "referrals", ref: "rewarded" },
];
