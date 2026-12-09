// The price calculator (issue #111): what a student's enrolment in a course costs today, with the
// promotions that apply. Rules: ./quote.ts (pure, shared with the enrol form). Rows: defaults 33, 36,
// 56, 194-198.
// - The branch is the student's and the day is today in the tenant's zone, both decided here (AC1).
// - Owner, branch managers and sales of the branch may ask; the accountant, HR and teachers get an
//   audited 403 (AC6, row 198). A student the user cannot see is not_found.
// - Only promotions of kind `standard` can be applied; the others are listed as needs_conditions (#112).
// - Read-only: no locks and no audit entry; the saved enrolment is audited.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { course, courseBranch, courseFee, student, type Tx } from "@/db";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { getVndRoundingRule } from "@/lib/money/round";
import type { VndRoundingRule } from "@/lib/money/round-core";
import { tenantToday } from "@/features/students/service";
import { computeQuote, type Quote, type QuoteError, type QuotePromotion, type QuoteResult } from "./quote";

export type PricingDeps = { tx: Tx; now?: () => Date };

export type PriceQuote = {
  studentId: string;
  branchId: string;
  courseId: string;
  /** Tenant zone; promotions valid today (row 196). */
  today: string;
  /** null: the course has no fee, so no promotions (the owner types a price). */
  feeVnd: number | null;
  /** For computeQuote on the client. */
  rounding: VndRoundingRule;
  /** Empty when feeVnd is null. */
  promotions: QuotePromotion[];
  /** computeQuote(fee, promotions, the valid part of the selection); null without a fee. */
  quote: Quote | null;
  selectionError: { error: QuoteError; promotionId: string } | null;
};

const quoteSchema = z.strictObject({
  studentId: z.uuid(),
  courseId: z.uuid(),
  selectedPromotionIds: z.array(z.uuid()).max(10).default([]),
});

type ApplicableRow = {
  promotion_id: string;
  name: string;
  kind: QuotePromotion["kind"];
  discount_type: QuotePromotion["discountType"];
  percent_bp: number | null;
  amount_vnd: string | number | null;
  combinable: boolean;
  valid_to: string | null;
  usage_limit: number | null;
  times_used: number;
};

/**
 * The promotions applicable today at the branch for the course (`app_promotions_applicable`, the
 * function behind listApplicablePromotions, #110), in the shape the quote works on. No permission
 * check of its own: callers have authorized the enrolment at the branch.
 */
async function readApplicable(tx: Tx, branchId: string, courseId: string): Promise<QuotePromotion[]> {
  const rows = (await tx.execute(sql`select * from app_promotions_applicable(${branchId}::uuid, ${courseId}::uuid)`)) as unknown as ApplicableRow[];
  return rows.map((r) => ({
    promotionId: r.promotion_id,
    name: r.name,
    kind: r.kind,
    discountType: r.discount_type,
    percentBp: r.percent_bp,
    amountVnd: r.amount_vnd === null ? null : Number(r.amount_vnd),
    combinable: r.combinable,
    validTo: r.valid_to === null ? null : String(r.valid_to).slice(0, 10),
    usageLimit: r.usage_limit,
    timesUsed: r.times_used,
  }));
}

/** AC1, AC6: the fee and every promotion valid today for the student's branch and the course, with amounts. */
export async function quotePrice(deps: PricingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PriceQuote>> {
  // HR, teachers and the accountant may not enrol: an audited 403 even when row security hides the student.
  authorize(ctx, "write", "enrolments", null, { entity: { type: "student" } });
  const parsed = quoteSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const { tx } = deps;

  const [s] = await tx.select({ id: student.id, branchId: student.branchId }).from(student).where(eq(student.id, input.studentId));
  if (!s) return fail("not_found");
  authorize(ctx, "write", "enrolments", s.branchId, { entity: { type: "student", id: s.id } });

  const [c] = await tx
    .select({ id: course.id, feeVnd: courseFee.feeVnd })
    .from(course)
    .innerJoin(courseBranch, and(eq(courseBranch.tenantId, course.tenantId), eq(courseBranch.courseId, course.id), eq(courseBranch.branchId, s.branchId)))
    .leftJoin(courseFee, and(eq(courseFee.tenantId, courseBranch.tenantId), eq(courseFee.courseId, courseBranch.courseId), eq(courseFee.branchId, courseBranch.branchId)))
    .where(and(eq(course.id, input.courseId), eq(course.status, "active")));
  if (!c) return fail("validation.invalid", { fields: { courseId: "enrolments.course_not_offered" } });

  const [{ today }, rounding] = await Promise.all([tenantToday(deps, ctx.tenantId), getVndRoundingRule(tx)]);
  const base = { studentId: s.id, branchId: s.branchId, courseId: c.id, today, rounding };
  const feeVnd = c.feeVnd ?? null;
  if (feeVnd === null) return ok({ ...base, feeVnd, promotions: [], quote: null, selectionError: null });

  const promotions = await readApplicable(tx, s.branchId, c.id);
  let selected = [...new Set(input.selectedPromotionIds)];
  let selectionError: PriceQuote["selectionError"] = null;
  let result: QuoteResult = computeQuote({ listPriceVnd: feeVnd, promotions, selectedIds: selected, rounding });
  // An invalid selection: the quote of the selection without the offending promotion, plus the reason.
  for (let i = 0; !result.ok && i <= selected.length; i++) {
    selectionError ??= { error: result.error, promotionId: result.promotionId };
    const drop = result.promotionId;
    selected = selected.filter((id) => id !== drop);
    result = computeQuote({ listPriceVnd: feeVnd, promotions, selectedIds: selected, rounding });
  }
  if (!result.ok) return fail("internal");
  return ok({ ...base, feeVnd, promotions, quote: result.quote, selectionError });
}

/**
 * For createEnrolment, inside its transaction (it authorizes already): the quote of the chosen
 * promotions on a list price, from the promotions applicable today. The database checks every line
 * again (enrolment_discount_guard, 0081).
 */
export async function priceDecision(
  tx: Tx,
  input: { branchId: string; courseId: string; listPriceVnd: number; promotionIds: string[] },
): Promise<QuoteResult> {
  const promotions = await readApplicable(tx, input.branchId, input.courseId);
  return computeQuote({ listPriceVnd: input.listPriceVnd, promotions, selectedIds: input.promotionIds, rounding: await getVndRoundingRule(tx) });
}
