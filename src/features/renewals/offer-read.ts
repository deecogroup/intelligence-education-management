// Reads the inputs of a renewal's offer (issue #128): app_renewal_offer_inputs (0139), as the
// system actor (worker) or as owner, branch manager or sales (preview); row security limits
// staff to their branches. Pricing itself is ./offer.ts.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { VndRoundingRule } from "@/lib/money/round-core";
import type { RenewalOfferInputs, RenewalOfferPromotion } from "./offer";

type Raw = Record<string, unknown>;

const day = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function promotion(p: Raw): RenewalOfferPromotion {
  return {
    promotionId: String(p.promotion_id),
    name: String(p.name),
    kind: p.kind as RenewalOfferPromotion["kind"],
    discountType: p.discount_type as RenewalOfferPromotion["discountType"],
    percentBp: num(p.percent_bp),
    amountVnd: num(p.amount_vnd),
    combinable: p.combinable === true,
    validFrom: day(p.valid_from),
    validTo: day(p.valid_to),
    usageLimit: num(p.usage_limit),
    timesUsed: num(p.times_used) ?? 0,
    renewalWindowDays: num(p.renewal_window_days),
  };
}

/** The offer's inputs for the renewal of `enrolmentId` on `asOf` (default: today in the tenant zone); undefined when none is visible. */
export async function readRenewalOfferInputs(tx: Tx, enrolmentId: string, asOf?: string): Promise<RenewalOfferInputs | undefined> {
  const rows = (await tx.execute(
    sql`select * from app_renewal_offer_inputs(${enrolmentId}::uuid, ${asOf ?? null}::date)`,
  )) as unknown as Raw[];
  const r = rows[0];
  if (!r) return undefined;
  const raw = typeof r.promotions === "string" ? (JSON.parse(r.promotions) as Raw[]) : ((r.promotions as Raw[] | null) ?? []);
  return {
    renewalId: String(r.renewal_id),
    renewalStatus: String(r.renewal_status),
    branchId: String(r.branch_id),
    studentId: String(r.student_id),
    enrolmentId: String(r.enrolment_id),
    asOf: day(r.as_of) as string,
    currentCourseId: String(r.current_course_id),
    endsOn: day(r.ends_on),
    endsOnEstimated: r.ends_on_estimated === true,
    sessionsLeft: num(r.sessions_left),
    offerCourseId: String(r.offer_course_id),
    offerCourseName: (r.offer_course_name as string | null) ?? null,
    listPriceVnd: num(r.list_price_vnd),
    siblingEnrolmentId: (r.sibling_enrolment_id as string | null) ?? null,
    siblingStudentId: (r.sibling_student_id as string | null) ?? null,
    conditionEnrolmentId: (r.condition_enrolment_id as string | null) ?? null,
    conditionEndsOn: day(r.condition_ends_on),
    conditionOpenFrom: day(r.condition_open_from),
    promotions: raw.map(promotion),
  };
}

/**
 * The center's rounding rule (settings money.rounding_unit_vnd and money.rounding_mode, defaults
 * row 33) through the database readers of 0087. The worker runs outside Next, where the
 * server-only settings reader cannot load; the worker and the staff preview both use this one so
 * they round alike.
 */
export async function readRoundingRule(tx: Tx): Promise<VndRoundingRule> {
  const [r] = (await tx.execute(sql`select app_vnd_rounding_unit() as unit, app_vnd_rounding_mode() as mode`)) as unknown as {
    unit: number;
    mode: string;
  }[];
  return { unitVnd: Number(r.unit) as VndRoundingRule["unitVnd"], mode: r.mode as VndRoundingRule["mode"] };
}
