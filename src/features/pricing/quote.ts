// The price calculator's rule (issue #111; defaults rows 33, 56, 199-202). Pure: no database and no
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
  /** Early renewal only (#112): days before the current course's last day the window opens. null otherwise. */
  renewalWindowDays: number | null;
};

/** What the database found for the student today (app_promotion_conditions, #112). Ids and dates only. */
export type QuoteConditions = {
  /** The day the quote is for (tenant zone) = app_promotion_conditions.as_of. */
  today: string;
  /** name null: the sibling is at a branch the caller cannot see. */
  sibling: { enrolmentId: string; studentId: string; studentName: string | null } | null;
  /**
   * The current course and its last day (after pauses). `openFrom` (#638): a course sold by sessions with
   * few enough lessons left is open since that day, whatever the promotion's days are; null = by days.
   */
  current: { enrolmentId: string; endsOn: string; openFrom: string | null } | null;
};

/** The reason a conditional promotion applies (staff only, defaults row 340). */
export type QuoteCondition =
  | { kind: "sibling"; enrolmentId: string; studentId: string; studentName: string | null }
  | { kind: "early_renewal"; enrolmentId: string; endsOn: string; windowOpensOn: string };

export const NO_CONDITIONS: QuoteConditions = { today: "1970-01-01", sibling: null, current: null };

/** ISO date minus days, calendar arithmetic in UTC. */
function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type QuoteDisabledReason =
  | "not_combinable" // another selected promotion, or this one, is not combinable (AC2)
  | "no_value" // its value on this list price rounds to 0 dong
  | "nothing_left" // the promotions already selected take the price to 0
  | "conditions_not_met"; // sibling / early_renewal: the student does not qualify today (#112)

export type QuoteOption = QuotePromotion & {
  /** What it gives on the list price alone. */
  valueVnd: number;
  selected: boolean;
  /** null = can be ticked / unticked. */
  disabledReason: QuoteDisabledReason | null;
  /** kind !== "standard": ticked by itself when its condition holds (row 339). */
  automatic: boolean;
  /** The reason (staff only); early_renewal also when the window is not open yet. */
  condition: QuoteCondition | null;
};

/**
 * A voucher code the caller already looked up and found usable today (#148): the database row of
 * `where code = upper(btrim($code))` under row security, active, not past its expiry and not used up.
 * It behaves like a combinable standard promotion with no course limit, same value rule and rounding.
 */
export type QuoteVoucher = {
  voucherId: string;
  /** Stored upper-case. Never written to the audit log. */
  code: string;
  discountType: PromotionDiscountType;
  percentBp: number | null;
  amountVnd: number | null;
  expiresOn: string;
  usageLimit: number;
  usedCount: number;
};

/** One discount line: a promotion (voucherId null) or a voucher (promotionId null), never both (#148). */
export type QuoteLine = { promotionId: string | null; voucherId: string | null; amountVnd: number; conditionEnrolmentId: string | null; payBy: string | null };

export type Quote = {
  listPriceVnd: number;
  options: QuoteOption[];
  lines: QuoteLine[];
  discountVnd: number;
  /** list - discount, an integer >= 0 (AC3). */
  agreedPriceVnd: number;
  /** A selected promotion is not combinable: a voucher cannot be added (#148, defaults row 142). */
  voucherBlocked: boolean;
};

export type QuoteError = "promotion_unavailable" | "not_combinable" | "no_value" | "nothing_left" | "conditions_not_met";

/** A voucher the calculator cannot take: not combinable with a selected promotion, no value, nothing left to discount. */
export type VoucherQuoteError = "voucher_not_combinable" | "voucher_no_value" | "voucher_nothing_left";

export type QuoteResult =
  | { ok: true; quote: Quote }
  | { ok: false; error: QuoteError; promotionId: string }
  | { ok: false; error: VoucherQuoteError; voucherId: string };

/** The value of one promotion on the list price alone (rule 1): never above the list price. */
export function promotionValue(listPriceVnd: number, p: Pick<QuotePromotion, "discountType" | "percentBp" | "amountVnd">, rounding: VndRoundingRule): number {
  if (p.discountType === "amount") return Math.min(Math.max(p.amountVnd ?? 0, 0), listPriceVnd);
  const bp = p.percentBp ?? 0;
  if (bp <= 0 || listPriceVnd <= 0) return 0;
  return Math.min(roundVnd(BigInt(listPriceVnd) * BigInt(bp), BigInt(10000), rounding), listPriceVnd);
}

type Met = { met: boolean; condition: QuoteCondition | null };

function conditionOf(p: QuotePromotion, c: QuoteConditions): Met {
  if (p.kind === "sibling") {
    return c.sibling
      ? { met: true, condition: { kind: "sibling", enrolmentId: c.sibling.enrolmentId, studentId: c.sibling.studentId, studentName: c.sibling.studentName } }
      : { met: false, condition: null };
  }
  if (p.kind === "early_renewal") {
    if (!c.current || p.renewalWindowDays === null) return { met: false, condition: null };
    const windowOpensOn = c.current.openFrom ?? addDays(c.current.endsOn, -p.renewalWindowDays);
    return {
      met: windowOpensOn <= c.today && c.today <= c.current.endsOn,
      condition: { kind: "early_renewal", enrolmentId: c.current.enrolmentId, endsOn: c.current.endsOn, windowOpensOn },
    };
  }
  return { met: true, condition: null };
}

/** The automatic selection (defaults row 339): met conditional promotions, the most valuable first, while combinable. */
export function autoSelection(input: { listPriceVnd: number; promotions: readonly QuotePromotion[]; conditions: QuoteConditions; rounding: VndRoundingRule }): string[] {
  const { listPriceVnd, rounding, conditions } = input;
  const candidates = input.promotions
    .map((p, index) => ({ p, index, value: promotionValue(listPriceVnd, p, rounding) }))
    .filter((v) => v.p.kind !== "standard" && v.value > 0 && conditionOf(v.p, conditions).met)
    .sort((a, b) => b.value - a.value || a.index - b.index);
  const taken: typeof candidates = [];
  let left = listPriceVnd;
  for (const v of candidates) {
    if (taken.length > 0 && (!v.p.combinable || taken.some((t) => !t.p.combinable))) continue;
    if (left === 0) continue;
    taken.push(v);
    left -= Math.min(v.value, left);
  }
  return taken.map((v) => v.p.promotionId);
}

export function computeQuote(input: {
  listPriceVnd: number;
  promotions: readonly QuotePromotion[];
  selectedIds: readonly string[];
  /** Usable vouchers applied to the price (#148); default none. Duplicates are the caller's to refuse. */
  vouchers?: readonly QuoteVoucher[];
  conditions: QuoteConditions;
  rounding: VndRoundingRule;
}): QuoteResult {
  const { listPriceVnd, promotions, rounding, conditions } = input;
  if (!Number.isSafeInteger(listPriceVnd) || listPriceVnd < 0) throw new RangeError("computeQuote: listPriceVnd must be an integer >= 0");
  const selectedSet = new Set(input.selectedIds);
  const known = new Set(promotions.map((p) => p.promotionId));
  for (const id of selectedSet) if (!known.has(id)) return { ok: false, error: "promotion_unavailable", promotionId: id };

  const valued = promotions.map((p) => ({ p, value: promotionValue(listPriceVnd, p, rounding), selected: selectedSet.has(p.promotionId), cond: conditionOf(p, conditions) }));
  const chosen = valued.filter((v) => v.selected);

  const unmet = chosen.find((v) => !v.cond.met);
  if (unmet) return { ok: false, error: "conditions_not_met", promotionId: unmet.p.promotionId };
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
    const c = v.cond.condition;
    lines.push({ promotionId: v.p.promotionId, voucherId: null, amountVnd, conditionEnrolmentId: c ? c.enrolmentId : null, payBy: c?.kind === "early_renewal" ? c.endsOn : null });
    left -= amountVnd;
  }

  // Vouchers come after the promotions, in voucher-id order (one global lock order, #148). A voucher is
  // a combinable standard promotion with no course limit: it stays out only next to a non-combinable promotion.
  const voucherBlocked = chosen.some((v) => !v.p.combinable);
  const chosenVouchers = [...(input.vouchers ?? [])].sort((a, b) => (a.voucherId < b.voucherId ? -1 : a.voucherId > b.voucherId ? 1 : 0));
  for (const v of chosenVouchers) {
    if (voucherBlocked) return { ok: false, error: "voucher_not_combinable", voucherId: v.voucherId };
    const value = promotionValue(listPriceVnd, v, rounding);
    if (value === 0) return { ok: false, error: "voucher_no_value", voucherId: v.voucherId };
    const amountVnd = Math.min(value, left);
    if (amountVnd === 0) return { ok: false, error: "voucher_nothing_left", voucherId: v.voucherId };
    lines.push({ promotionId: null, voucherId: v.voucherId, amountVnd, conditionEnrolmentId: null, payBy: null });
    left -= amountVnd;
  }

  const anyBlocking = voucherBlocked;
  const options: QuoteOption[] = valued.map((v) => {
    let disabledReason: QuoteDisabledReason | null = null;
    if (!v.cond.met) disabledReason = "conditions_not_met";
    else if (!v.selected) {
      if ((chosen.length > 0 && (!v.p.combinable || anyBlocking)) || (chosenVouchers.length > 0 && !v.p.combinable)) disabledReason = "not_combinable";
      else if (v.value === 0) disabledReason = "no_value";
      else if (left === 0) disabledReason = "nothing_left";
    }
    return { ...v.p, valueVnd: v.value, selected: v.selected, disabledReason, automatic: v.p.kind !== "standard", condition: v.cond.condition };
  });

  return { ok: true, quote: { listPriceVnd, options, lines, discountVnd: listPriceVnd - left, agreedPriceVnd: left, voucherBlocked } };
}
