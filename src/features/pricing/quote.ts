// The price calculator's rule (issue #111; defaults rows 33, 56, 194-197). Pure: no database and no
// `server-only`, so the server (quotePrice, createEnrolment) and the enrol form (live updates, AC2)
// run the very same code. Integers only; percent discounts round with the shared `roundVnd`.
import type { PromotionDiscountType, PromotionKind } from "@/db";
import { roundVnd, type VndRoundingRule } from "@/lib/money/round-core";

export type QuotePromotion = {
  promotionId: string;
  name: string;
  kind: PromotionKind;
  discountType: PromotionDiscountType;
  percentBp: number | null;
  amountVnd: number | null;
  combinable: boolean;
  validTo: string | null;
  usageLimit: number | null;
  timesUsed: number;
};

export type QuoteDisabledReason =
  | "not_combinable" // another selected promotion, or this one, is not combinable (AC2)
  | "no_value" // its value on this list price rounds to 0 dong
  | "nothing_left" // the promotions already selected take the price to 0
  | "needs_conditions"; // sibling / early_renewal: conditions are #112's, not offered yet

export type QuoteOption = QuotePromotion & {
  /** What it gives on the list price alone. */
  valueVnd: number;
  selected: boolean;
  /** null = can be ticked / unticked. */
  disabledReason: QuoteDisabledReason | null;
};

export type QuoteLine = { promotionId: string; amountVnd: number };

export type Quote = {
  listPriceVnd: number;
  options: QuoteOption[];
  lines: QuoteLine[];
  discountVnd: number;
  /** list - discount, an integer >= 0 (AC3). */
  agreedPriceVnd: number;
};

export type QuoteError = "promotion_unavailable" | "not_combinable" | "no_value" | "nothing_left" | "needs_conditions";

export type QuoteResult = { ok: true; quote: Quote } | { ok: false; error: QuoteError; promotionId: string };

/** The value of one promotion on the list price alone (rule 1): never above the list price. */
export function promotionValue(listPriceVnd: number, p: Pick<QuotePromotion, "discountType" | "percentBp" | "amountVnd">, rounding: VndRoundingRule): number {
  if (p.discountType === "amount") return Math.min(Math.max(p.amountVnd ?? 0, 0), listPriceVnd);
  const bp = p.percentBp ?? 0;
  if (bp <= 0 || listPriceVnd <= 0) return 0;
  return Math.min(roundVnd(BigInt(listPriceVnd) * BigInt(bp), BigInt(10000), rounding), listPriceVnd);
}

export function computeQuote(input: {
  listPriceVnd: number;
  promotions: readonly QuotePromotion[];
  selectedIds: readonly string[];
  rounding: VndRoundingRule;
}): QuoteResult {
  const { listPriceVnd, promotions, rounding } = input;
  if (!Number.isSafeInteger(listPriceVnd) || listPriceVnd < 0) throw new RangeError("computeQuote: listPriceVnd must be an integer >= 0");
  const selectedSet = new Set(input.selectedIds);
  const known = new Set(promotions.map((p) => p.promotionId));
  for (const id of selectedSet) if (!known.has(id)) return { ok: false, error: "promotion_unavailable", promotionId: id };

  const valued = promotions.map((p) => ({ p, value: promotionValue(listPriceVnd, p, rounding), selected: selectedSet.has(p.promotionId) }));
  const chosen = valued.filter((v) => v.selected);

  const needs = chosen.find((v) => v.p.kind !== "standard");
  if (needs) return { ok: false, error: "needs_conditions", promotionId: needs.p.promotionId };
  if (chosen.length > 1) {
    const blocker = chosen.find((v) => !v.p.combinable);
    if (blocker) return { ok: false, error: "not_combinable", promotionId: blocker.p.promotionId };
  }

  const lines: QuoteLine[] = [];
  let left = listPriceVnd;
  for (const v of chosen) {
    if (v.value === 0) return { ok: false, error: "no_value", promotionId: v.p.promotionId };
    const amountVnd = Math.min(v.value, left);
    if (amountVnd === 0) return { ok: false, error: "nothing_left", promotionId: v.p.promotionId };
    lines.push({ promotionId: v.p.promotionId, amountVnd });
    left -= amountVnd;
  }

  const anyBlocking = chosen.length > 0 && chosen.some((v) => !v.p.combinable);
  const options: QuoteOption[] = valued.map((v) => {
    let disabledReason: QuoteDisabledReason | null = null;
    if (v.p.kind !== "standard") disabledReason = "needs_conditions";
    else if (!v.selected) {
      if (chosen.length > 0 && (!v.p.combinable || anyBlocking)) disabledReason = "not_combinable";
      else if (v.value === 0) disabledReason = "no_value";
      else if (left === 0) disabledReason = "nothing_left";
    }
    return { ...v.p, valueVnd: v.value, selected: v.selected, disabledReason };
  });

  return { ok: true, quote: { listPriceVnd, options, lines, discountVnd: listPriceVnd - left, agreedPriceVnd: left } };
}
