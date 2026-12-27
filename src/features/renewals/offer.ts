// The price of a renewal offer (issue #128; defaults rows 340-341, 344). Pure: no database and no
// `server-only`, so the worker (message text) and the staff preview compute the very same offer.
// The discounts are never re-implemented here: the row of app_renewal_offer_inputs is mapped to
// the price calculator's inputs (quote.ts: autoSelection, computeQuote, #111/#112).
import type { PromotionDiscountType, PromotionKind } from "@/db";
import type { VndRoundingRule } from "@/lib/money/round-core";
import { autoSelection, computeQuote, type QuoteConditions, type QuotePromotion } from "@/features/pricing/quote";

/** One promotion of the definer's `promotions` array, in camelCase. Dates are `YYYY-MM-DD`. */
export type RenewalOfferPromotion = {
  promotionId: string;
  name: string;
  kind: PromotionKind;
  discountType: PromotionDiscountType;
  percentBp: number | null;
  amountVnd: number | null;
  combinable: boolean;
  validFrom: string | null;
  validTo: string | null;
  usageLimit: number | null;
  timesUsed: number;
  renewalWindowDays: number | null;
};

/** A row of app_renewal_offer_inputs (0139, 0176), typed. Ids and dates only: never a sibling's name. */
export type RenewalOfferInputs = {
  renewalId: string;
  renewalStatus: string;
  branchId: string;
  studentId: string;
  enrolmentId: string;
  /** Tenant calendar day the offer is for. */
  asOf: string;
  currentCourseId: string;
  /** The current course's last day (null when it cannot be told). */
  endsOn: string | null;
  endsOnEstimated: boolean;
  sessionsLeft: number | null;
  offerCourseId: string;
  offerCourseName: string | null;
  /** null = the offer course cannot be priced (not active, not offered at the branch, no fee). */
  listPriceVnd: number | null;
  siblingEnrolmentId: string | null;
  siblingStudentId: string | null;
  conditionEnrolmentId: string | null;
  conditionEndsOn: string | null;
  /** Early renewal open since this day by the lessons left (#638); null = by the promotion's days. */
  conditionOpenFrom: string | null;
  promotions: RenewalOfferPromotion[];
};

export type RenewalOffer = {
  offerCourseId: string;
  offerCourseName: string | null;
  /** What the family pays: list price minus the automatic discounts. */
  amountVnd: number;
  listPriceVnd: number;
  /** Early-renewal discount only: the first and last day the amount holds. null without one. */
  offerFrom: string | null;
  offerTo: string | null;
  /** True when the early window has not opened on `asOf` (offerFrom is after it). */
  opensLater: boolean;
};

/**
 * The renewal's offer on `inputs.asOf`, or null when the course cannot be priced. Defaults row
 * 341: while the current course has not ended (`asOf <= conditionEndsOn`) the conditions are
 * judged on its last day, which every early-renewal window contains, so a reminder sent before
 * the window opens already shows the early price; after the last day they are judged on `asOf`.
 */
export function renewalOffer(inputs: RenewalOfferInputs, rounding: VndRoundingRule): RenewalOffer | null {
  const listPriceVnd = inputs.listPriceVnd;
  if (listPriceVnd === null) return null;
  const promotions: QuotePromotion[] = inputs.promotions.map((p) => ({
    promotionId: p.promotionId,
    name: p.name,
    kind: p.kind,
    discountType: p.discountType,
    percentBp: p.percentBp,
    amountVnd: p.amountVnd,
    combinable: p.combinable,
    validTo: p.validTo,
    usageLimit: p.usageLimit,
    timesUsed: p.timesUsed,
    renewalWindowDays: p.renewalWindowDays,
  }));
  const endsOn = inputs.conditionEndsOn;
  const today = endsOn !== null && inputs.asOf <= endsOn ? endsOn : inputs.asOf;
  const conditions: QuoteConditions = {
    today,
    sibling:
      inputs.siblingEnrolmentId && inputs.siblingStudentId
        ? { enrolmentId: inputs.siblingEnrolmentId, studentId: inputs.siblingStudentId, studentName: null }
        : null,
    current: inputs.conditionEnrolmentId && endsOn ? { enrolmentId: inputs.conditionEnrolmentId, endsOn, openFrom: inputs.conditionOpenFrom } : null,
  };
  const selectedIds = autoSelection({ listPriceVnd, promotions, conditions, rounding });
  let result = computeQuote({ listPriceVnd, promotions, selectedIds, conditions, rounding });
  // The automatic selection is valid by construction; never let a pricing error stop a reminder.
  if (!result.ok) result = computeQuote({ listPriceVnd, promotions, selectedIds: [], conditions, rounding });
  if (!result.ok) return null;
  const quote = result.quote;
  let offerFrom = null as string | null;
  let offerTo = null as string | null;
  for (const line of quote.lines) {
    if (line.payBy === null) continue;
    const option = quote.options.find((o) => o.promotionId === line.promotionId);
    const opens = option?.condition?.kind === "early_renewal" ? option.condition.windowOpensOn : null;
    if (opens === null) continue;
    const from = opens > inputs.asOf ? opens : inputs.asOf;
    // Several early-renewal lines: the window every one of them holds in.
    offerFrom = offerFrom === null || from > offerFrom ? from : offerFrom;
    offerTo = offerTo === null || line.payBy < offerTo ? line.payBy : offerTo;
  }
  return {
    offerCourseId: inputs.offerCourseId,
    offerCourseName: inputs.offerCourseName,
    amountVnd: quote.agreedPriceVnd,
    listPriceVnd,
    offerFrom,
    offerTo,
    opensLater: offerFrom !== null && offerFrom > inputs.asOf,
  };
}
