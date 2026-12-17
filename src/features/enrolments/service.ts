// Enrol a student in a course by hand (issue #34). Rules:
// - Owner, branch managers and sales enrol students of their branches (permission map
//   `enrolments.write`; the database checks it again: enrolment_records_insert, 0021). The
//   accountant, HR and teachers: 403. A student outside the user's branches: not_found.
// - The course must be active and offered at the student's branch (422 otherwise).
// - Sessions purchased default to the course length for courses sold by sessions; courses sold
//   by months store none (defaults row 29).
// - The agreed price defaults to the course's current fee at the branch and is stored as
//   revision 1 of enrolment_price in whole VND; later fee changes never touch it (AC6). Until
//   discount approval exists only the owner may set another price, with a reason code
//   (defaults row 21; enrolment_price_fee_guard, 0021). A course without a fee can be enrolled
//   by the owner only (they type the price).
// - An active enrolment of the student in the same course is a warning: staff confirm (AC5).
// - Promotions (issue #111): the form sends the ticked promotion ids and the price it showed. The
//   price is recomputed here under the student lock from the promotions valid today (the shared
//   rule, features/pricing/quote.ts); a mismatch is `quote_changed`, a promotion that went away is
//   `promotion_unavailable`. One enrolment_discount line per promotion, in promotion_id order (one
//   global lock order); the database re-checks every line and raises the usage count.
// - Vouchers (issue #148, FEATURE_VOUCHERS): the form sends the typed codes (`voucherCodes`); each is
//   looked up under row security (`code = upper(btrim(code))`, the student's branch) and applied like a
//   combinable promotion with no course limit. Voucher lines follow the promotion lines, in voucher_id
//   order; the database locks the voucher row and counts the use (0148). A use is never given back.
// - A lead (or a student who had left) becomes enrolled; one `enrolment.created` audit entry.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  appUser,
  course,
  courseBranch,
  courseFee,
  enrolment,
  enrolmentDiscount,
  enrolmentPrice,
  student,
  userBranch,
  type Tx,
} from "@/db";
import type { BillingUnit, StudentStatus } from "@/db/schema";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import {
  OVERDUE_OVERRIDE_REASON_CODES,
  PRICE_OVERRIDE_REASON_CODES,
} from "@/lib/audit/actions";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { MAX_VND, parseVnd } from "@/lib/format/money";
import {
  getStudentOverdue,
  type StudentOverdue,
} from "@/modules/records/overdue";
import { getTenantSetting } from "@/lib/settings/read";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { getLatestPlacement } from "@/features/assessments/placement";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { markLeadEnrolled } from "@/features/leads/service";
import type { QuoteLine } from "@/features/pricing/quote";
import { priceDecision } from "@/features/pricing/service";
import { manualDiscountsEnabled } from "@/features/manual-discounts/flag";
import { vouchersEnabled } from "@/features/vouchers/flag";

export type EnrolmentDeps = {
  tx: Tx;
  request?: AuditRequest;
  now?: () => Date;
};

export type EnrolCourseOption = {
  id: string;
  name: string;
  level: string | null;
  billingUnit: BillingUnit;
  /** Sessions or months, by billing unit. */
  length: number;
  /** Current fee at the student's branch; null when none is set. */
  feeVnd: number | null;
  /** The student already has an active enrolment in this course (AC5). */
  activeEnrolment: boolean;
};

export type EnrolOptions = {
  student: {
    id: string;
    fullName: string;
    studentCode: string;
    status: StudentStatus;
    branchId: string;
  };
  courses: EnrolCourseOption[];
  /** Active sales staff of the student's branch (plus the user when they are sales). */
  salespeople: { id: string; fullName: string }[];
  defaultSalespersonId: string | null;
  /** Only the owner may set a price other than the fee (defaults row 21). */
  canChangePrice: boolean;
  /** Owner, branch managers and sales see the promotions of the day and tick them (#111). */
  canApplyPromotions: boolean;
  /** FEATURE_VOUCHERS is on: the form shows the voucher code field (#148). */
  vouchersEnabled: boolean;
  /**
   * FEATURE_MANUAL_DISCOUNTS is on and the user is a branch manager (#147, defaults row 21): their price change is a discount
   * request on the enrolment, which the form says where the read-only price note is.
   */
  manualDiscountsEnabled: boolean;
  /** The student's overdue tuition; null when none, or when the block is switched off (#120). */
  overdue: StudentOverdue | null;
  /** Owner, or a branch manager of the student's branch: may enrol despite overdue tuition. */
  canOverrideOverdue: boolean;
  /**
   * The suggested level from the student's latest placement test (#165 AC2, defaults row 359): the
   * level and the day it was assessed; null when there is none or it has no level. `student.level`
   * is never written from it.
   */
  placement: { level: string; assessedOn: string } | null;
  today: string;
};

/** A start date more than a year before or after today is a typing error (history comes by import). */
const MAX_DAYS = 366;

export const createEnrolmentSchema = z.strictObject({
  studentId: z.uuid(),
  courseId: z.uuid({ error: "validation.required" }),
  startDate: z.iso.date({ error: "enrolments.invalid_date" }),
  salespersonUserId: z
    .union([z.literal(""), z.uuid()])
    .transform((v) => (v === "" ? null : v)),
  /** Owner only; empty = the course fee. */
  agreedPriceVnd: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v, c) => {
      if (v === undefined || v === "") return null;
      const n = parseVnd(v);
      if (n === null) {
        c.addIssue({ code: "custom", message: "enrolments.invalid_price" });
        return z.NEVER;
      }
      return n;
    }),
  reasonCode: z
    .union([z.literal(""), z.enum(PRICE_OVERRIDE_REASON_CODES)])
    .optional(),
  /** Promotions ticked on the price calculator (#111); distinct. */
  promotionIds: z.array(z.uuid()).max(10).default([]),
  /** Voucher codes typed on the price calculator (#148, FEATURE_VOUCHERS); at most three, distinct. */
  voucherCodes: z.array(z.string().trim().min(1).max(64)).max(3).default([]),
  /** The agreed price the form showed; a different price on the server is `quote_changed`. */
  expectedAgreedPriceVnd: z.number().int().nonnegative().max(MAX_VND).optional(),
  /** Staff saw the "already enrolled" warning and chose to save anyway (AC5). */
  overrideDuplicate: z.boolean().optional(),
  /** Owner or branch manager going ahead despite overdue tuition, with a reason (#120). */
  overdueOverride: z
    .strictObject({ reasonCode: z.enum(OVERDUE_OVERRIDE_REASON_CODES) })
    .optional(),
}).refine((v) => (v.promotionIds.length === 0 && v.voucherCodes.length === 0) || v.expectedAgreedPriceVnd !== undefined, {
  // A discounted price nobody confirmed is never saved.
  path: ["expectedAgreedPriceVnd"],
  message: "validation.invalid",
});

const FEE_GUARD = new Set([
  "enrolment_price_list_price_fee",
  "enrolment_price_fee_required",
  "enrolment_price_owner_override",
]);
const isOverdueBlock = (e: unknown) => {
  const err = e as {
    constraint_name?: string;
    cause?: { constraint_name?: string };
  };
  return (err.cause ?? err).constraint_name === "enrolment_overdue_block";
};
// payments.overdue_blocks_enrolment stored with a value that is not true or false: the guard's
// reader (app_overdue_blocks_enrolment) raises 22023 on every enrolment insert until it is saved again.
const isOverdueSettingInvalid = (e: unknown) => {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const c = err.cause ?? err;
  return c.code === "22023" && (c.message ?? "").includes("payments.overdue_blocks_enrolment");
};
const pgError = (e: unknown) => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  return err.cause ?? err;
};
/** Discount-line errors of migration 0084 / 0051 (see architecture.md, "error codes the app maps"). */
const DISCOUNT_ERRORS: Record<string, ErrorCode> = {
  enrolment_discount_promotion_unavailable: "enrolments.promotion_unavailable",
  enrolment_discount_usage_limit: "enrolments.promotion_used_up",
  enrolment_discount_not_combinable: "enrolments.promotions_not_combinable",
  // A sibling / early-renewal condition changed between the quote and the save (#112): the form refreshes.
  enrolment_discount_condition_not_met: "enrolments.promotion_unavailable",
  enrolment_price_list_price_fee: "conflict.stale",
  // The app's arithmetic disagrees with the database: a bug, or terms edited between reads.
  enrolment_discount_over_promotion_value: "conflict.stale",
  // Voucher lines (#148, 0148). A voucher of another branch fails the foreign key first.
  enrolment_discount_voucher_unavailable: "enrolments.voucher_invalid",
  enrolment_discount_voucher_fk: "enrolments.voucher_invalid",
  voucher_unavailable: "enrolments.voucher_invalid",
  enrolment_discount_voucher_used_up: "enrolments.voucher_used_up",
  voucher_usage_check: "enrolments.voucher_used_up",
  enrolment_discount_over_voucher_value: "conflict.stale",
  enrolment_discount_over_list_price: "conflict.stale",
  enrolment_discount_agreed_price: "conflict.stale",
  enrolment_price_owner_override: "conflict.stale",
  enrolment_price_fee_required: "conflict.stale",
};
const isFeeGuard = (e: unknown) => {
  const err = e as {
    constraint_name?: string;
    cause?: { constraint_name?: string };
  };
  return FEE_GUARD.has((err.cause ?? err).constraint_name ?? "");
};

const invalid = (fields: Record<string, string>) =>
  fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    if (out[key]) continue;
    out[key] = /^[a-z_]+\.[a-z_]+$/.test(issue.message)
      ? issue.message
      : "validation.invalid";
  }
  return out;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The student as stored, under RLS; null when hidden (other branch or tenant). */
async function readStudent(tx: Tx, id: string) {
  const [row] = await tx
    .select({
      id: student.id,
      fullName: student.fullName,
      studentCode: student.studentCode,
      status: student.status,
      branchId: student.branchId,
    })
    .from(student)
    .where(eq(student.id, id));
  return row ?? null;
}

/** Active courses offered at the branch, with the fee there (RLS: tuition readers only). */
async function offeredCourses(tx: Tx, branchId: string, courseIds?: string[]) {
  return tx
    .select({
      id: course.id,
      name: course.name,
      level: course.level,
      billingUnit: course.billingUnit,
      sessionCount: course.sessionCount,
      monthCount: course.monthCount,
      feeVnd: courseFee.feeVnd,
    })
    .from(course)
    .innerJoin(
      courseBranch,
      and(
        eq(courseBranch.tenantId, course.tenantId),
        eq(courseBranch.courseId, course.id),
        eq(courseBranch.branchId, branchId),
      ),
    )
    .leftJoin(
      courseFee,
      and(
        eq(courseFee.tenantId, courseBranch.tenantId),
        eq(courseFee.courseId, courseBranch.courseId),
        eq(courseFee.branchId, courseBranch.branchId),
      ),
    )
    .where(
      and(
        eq(course.status, "active"),
        courseIds ? inArray(course.id, courseIds) : undefined,
      ),
    )
    .orderBy(asc(course.name), asc(course.id));
}

/** Active sales staff with access to the branch. */
async function branchSalespeople(tx: Tx, branchId: string) {
  return tx
    .select({ id: appUser.id, fullName: appUser.fullName })
    .from(appUser)
    .innerJoin(
      userBranch,
      and(
        eq(userBranch.tenantId, appUser.tenantId),
        eq(userBranch.userId, appUser.id),
        eq(userBranch.branchId, branchId),
      ),
    )
    .where(and(eq(appUser.role, "sales"), eq(appUser.status, "active")))
    .orderBy(asc(appUser.fullName), asc(appUser.id));
}

async function activeCourseIds(
  tx: Tx,
  studentId: string,
): Promise<Set<string>> {
  const rows = await tx
    .select({ courseId: enrolment.courseId })
    .from(enrolment)
    .where(
      and(eq(enrolment.studentId, studentId), eq(enrolment.status, "active")),
    );
  return new Set(rows.map((r) => r.courseId));
}

const lengthOf = (c: {
  billingUnit: BillingUnit;
  sessionCount: number | null;
  monthCount: number | null;
}) => (c.billingUnit === "sessions" ? c.sessionCount : c.monthCount) ?? 0;

/** What the enrol form needs (AC1, AC2). null = student not found for this user. */
export async function enrolOptions(
  deps: EnrolmentDeps,
  ctx: PermissionContext,
  studentId: string,
): Promise<EnrolOptions | null> {
  const s = await readStudent(deps.tx, studentId);
  if (!s) return null;
  authorize(ctx, "write", "enrolments", s.branchId, {
    entity: { type: "student", id: s.id },
  });
  const blocking = await getTenantSetting(
    deps.tx,
    "payments.overdue_blocks_enrolment",
  );
  // The suggested level of a placement test (#165 AC2) is behind FEATURE_PLACEMENT_TESTS: no read when it is off.
  const latestPlacement = placementTestsEnabled() ? await getLatestPlacement(deps.tx, ctx, s.id) : null;
  const [courses, active, people, { today }, overdue] = await Promise.all([
    offeredCourses(deps.tx, s.branchId),
    activeCourseIds(deps.tx, s.id),
    branchSalespeople(deps.tx, s.branchId),
    tenantToday(deps, ctx.tenantId),
    blocking ? getStudentOverdue(deps.tx, s.id) : Promise.resolve(null),
  ]);
  const isSales = ctx.role === "sales";
  return {
    student: s,
    courses: courses.map((c) => ({
      id: c.id,
      name: c.name,
      level: c.level,
      billingUnit: c.billingUnit,
      length: lengthOf(c),
      feeVnd: c.feeVnd ?? null,
      activeEnrolment: active.has(c.id),
    })),
    salespeople: people,
    defaultSalespersonId:
      isSales && people.some((p) => p.id === ctx.userId) ? ctx.userId : null,
    canChangePrice: ctx.role === "owner",
    canApplyPromotions: true,
    vouchersEnabled: vouchersEnabled(),
    manualDiscountsEnabled: manualDiscountsEnabled() && ctx.role === "branch_manager",
    overdue,
    canOverrideOverdue: can(ctx, "write", "overdue_override", s.branchId),
    placement: latestPlacement?.level ? { level: latestPlacement.level, assessedOn: latestPlacement.assessedOn } : null,
    today,
  };
}

/** AC1–AC7: saves the enrolment, its agreed price and the student's new status. */
export async function createEnrolment(
  deps: EnrolmentDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ id: string; studentId: string }>> {
  authorize(ctx, "write", "enrolments", null, { entity: { type: "student" } });
  const parsed = createEnrolmentSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;

  // Lock the student: concurrent enrolments of one student run one after the other (AC5).
  await tx.execute(
    sql`select 1 from student where id = ${input.studentId} for no key update`,
  );
  const s = await readStudent(tx, input.studentId);
  if (!s) return fail("not_found");
  authorize(ctx, "write", "enrolments", s.branchId, {
    entity: { type: "student", id: s.id },
  });

  const { today } = await tenantToday(deps, ctx.tenantId);
  if (
    input.startDate > addDays(today, MAX_DAYS) ||
    input.startDate < addDays(today, -MAX_DAYS)
  ) {
    return invalid({ startDate: "enrolments.date_too_far" });
  }

  const [c] = await offeredCourses(tx, s.branchId, [input.courseId]);
  if (!c) return invalid({ courseId: "enrolments.course_not_offered" });

  if (input.salespersonUserId) {
    const people = await branchSalespeople(tx, s.branchId);
    if (!people.some((p) => p.id === input.salespersonUserId))
      return invalid({ salespersonUserId: "enrolments.salesperson_invalid" });
  }

  // Price (defaults row 21). The database checks the same rules again (0021, 0084).
  const fee = c.feeVnd ?? null;
  const owner = ctx.role === "owner";
  if (new Set(input.promotionIds).size !== input.promotionIds.length) {
    return invalid({ promotionIds: "validation.invalid" });
  }
  // Promotions and a price of the owner's own do not mix (defaults row 202).
  const voucherCodes = input.voucherCodes.map((c) => c.toUpperCase());
  if (voucherCodes.length > 0 && !vouchersEnabled()) return invalid({ voucherCodes: "enrolments.voucher_invalid" });
  if (new Set(voucherCodes).size !== voucherCodes.length) return invalid({ voucherCodes: "enrolments.voucher_duplicate" });
  const discounted = input.promotionIds.length > 0 || voucherCodes.length > 0;
  if (discounted && input.agreedPriceVnd !== null && input.agreedPriceVnd !== fee) {
    return invalid({ agreedPriceVnd: "enrolments.override_with_promotions" });
  }
  if (discounted && fee === null) return invalid({ courseId: "enrolments.course_has_no_fee" });
  let agreed = fee;
  let reasonCode: (typeof PRICE_OVERRIDE_REASON_CODES)[number] | null = null;
  if (input.agreedPriceVnd !== null && input.agreedPriceVnd !== fee) {
    if (!owner) return fail("auth.forbidden");
    agreed = input.agreedPriceVnd;
    // A course without a fee: the owner's price is the price, not a change of it.
    if (fee !== null) {
      if (!input.reasonCode)
        return invalid({ reasonCode: "enrolments.reason_required" });
      reasonCode = input.reasonCode;
    }
  }
  if (agreed === null)
    return invalid(
      owner
        ? { agreedPriceVnd: "enrolments.price_required" }
        : { courseId: "enrolments.course_has_no_fee" },
    );

  const duplicate = (await activeCourseIds(tx, s.id)).has(c.id);
  if (duplicate && !input.overrideDuplicate) {
    return fail("enrolments.already_enrolled", { meta: { courseId: c.id } });
  }

  // Overdue tuition blocks a new enrolment (issue #120, defaults row 143). The database checks it
  // again (enrolment_overdue_guard, 0056): it wants the override entry written here.
  let overdueOverridden = false;
  let overdueFound: Awaited<ReturnType<typeof getStudentOverdue>> = null;
  if (await getTenantSetting(tx, "payments.overdue_blocks_enrolment")) {
    const overdue = await getStudentOverdue(tx, s.id);
    if (overdue) {
      const canOverride = can(ctx, "write", "overdue_override", s.branchId);
      if (!input.overdueOverride) {
        return fail("enrolments.overdue_blocked", {
          meta: {
            overdueVnd: overdue.overdueVnd,
            overdueSince: overdue.overdueSince,
            overdueCount: overdue.overdueCount,
            canOverride: canOverride ? 1 : 0,
          },
        });
      }
      // Not allowed to override: a refusal that is audited (permission.denied) like any other.
      if (!canOverride) {
        authorize(ctx, "write", "overdue_override", s.branchId, { entity: { type: "student", id: s.id } });
      }
      overdueFound = overdue;
      overdueOverridden = true;
    }
  }

  // The price with the ticked promotions, recomputed here from the promotions valid today (#111,
  // defaults rows 199-201), before anything is written (a failed Result does not roll back).
  // The owner's own price (a different agreed price) takes no promotions.
  let lines: QuoteLine[] = [];
  if (fee !== null && agreed === fee) {
    const decision = await priceDecision(tx, { branchId: s.branchId, studentId: s.id, courseId: c.id, listPriceVnd: fee, promotionIds: input.promotionIds, voucherCodes, today });
    if (!decision.ok) {
      if ("code" in decision) {
        return fail(decision.error === "voucher_used_up" ? "enrolments.voucher_used_up" : "enrolments.voucher_invalid", { fields: { voucherCodes: decision.error === "voucher_used_up" ? "enrolments.voucher_used_up" : "enrolments.voucher_invalid" } });
      }
      if ("voucherId" in decision) {
        // A selected promotion is not combinable with a voucher, or the voucher gives nothing (#148, row 142).
        return fail(decision.error === "voucher_not_combinable" ? "enrolments.promotions_not_combinable" : "enrolments.voucher_invalid", { meta: { voucherId: decision.voucherId } });
      }
      return fail(decision.error === "not_combinable" ? "enrolments.promotions_not_combinable" : "enrolments.promotion_unavailable", {
        meta: { promotionId: decision.promotionId },
      });
    }
    if (input.expectedAgreedPriceVnd !== undefined && input.expectedAgreedPriceVnd !== decision.quote.agreedPriceVnd) {
      return fail("enrolments.quote_changed", { meta: { agreedPriceVnd: decision.quote.agreedPriceVnd } });
    }
    agreed = decision.quote.agreedPriceVnd;
    // One global lock order: promotion lines first (promotion id order), then voucher lines (voucher id
    // order), so two enrolments sharing promotions or vouchers never deadlock (#148, architecture.md).
    const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    lines = [
      ...decision.quote.lines.filter((l) => l.promotionId !== null).sort((a, b) => byId(a.promotionId!, b.promotionId!)),
      ...decision.quote.lines.filter((l) => l.voucherId !== null).sort((a, b) => byId(a.voucherId!, b.voucherId!)),
    ];
  }
  const discountVnd = lines.reduce((sum, l) => sum + l.amountVnd, 0);

  // The override entry is written only now: a failed quote above must leave no audit entry (fail() does not roll back).
  if (overdueOverridden && overdueFound && input.overdueOverride) {
    const overdue = overdueFound;
    await writeAudit(tx, {
      action: "enrolment.overdue_override",
      entityType: "student",
      entityId: s.id,
      branchId: s.branchId,
      metadata: {
        courseId: c.id,
        overdueVnd: overdue.overdueVnd,
        overdueSince: overdue.overdueSince,
        overdueCount: overdue.overdueCount,
        reasonCode: input.overdueOverride.reasonCode,
      },
      request: deps.request,
    });
  }

  let e: { id: string; sessionsPurchased: number | null };
  try {
    [e] = await tx
      .insert(enrolment)
      .values({
        tenantId: ctx.tenantId,
        branchId: s.branchId,
        studentId: s.id,
        courseId: c.id,
        startDate: input.startDate,
        sessionsPurchased: c.billingUnit === "sessions" ? c.sessionCount : null,
        status: "active",
        salespersonUserId: input.salespersonUserId,
        source: "manual",
      })
      .returning({
        id: enrolment.id,
        sessionsPurchased: enrolment.sessionsPurchased,
      });
  } catch (err) {
    // Something fell overdue between the read and the insert (or the setting was just switched
    // on). The error aborts the transaction, so return at once; the user reloads and sees why.
    if (isOverdueBlock(err)) return fail("enrolments.overdue_blocked");
    if (isOverdueSettingInvalid(err)) return fail("enrolments.overdue_setting_invalid");
    throw err;
  }
  try {
    await tx.insert(enrolmentPrice).values({
      tenantId: ctx.tenantId,
      branchId: s.branchId,
      enrolmentId: e.id,
      revision: 1,
      listPriceVnd: fee,
      agreedPriceVnd: agreed,
      createdBy: ctx.userId,
    });
  } catch (err) {
    // The fee changed between our read and the insert (enrolment_price_fee_guard, 0021). The
    // error aborts the transaction, so return at once (it rolls back); the user reloads.
    if (isFeeGuard(err)) return fail("conflict.stale");
    throw err;
  }
  if (lines.length > 0) {
    try {
      // Each insert locks its promotion row and raises its usage count (enrolment_discount_guard).
      for (const l of lines) {
        await tx.insert(enrolmentDiscount).values({
          tenantId: ctx.tenantId,
          branchId: s.branchId,
          enrolmentId: e.id,
          priceRevision: 1,
          promotionId: l.promotionId,
          voucherId: l.voucherId,
          amountVnd: l.amountVnd,
          conditionEnrolmentId: l.conditionEnrolmentId,
          payBy: l.payBy,
        });
      }
      await tx.execute(sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price immediate`);
    } catch (err) {
      // The error aborts the transaction, so return at once (it rolls back); the form refreshes.
      const pg = pgError(err);
      // The same voucher twice in one price decision (enrolment_discount_tenant_price_voucher_key, 23505).
      if (pg.code === "23505" && pg.constraint_name === "enrolment_discount_tenant_price_voucher_key") return invalid({ voucherCodes: "enrolments.voucher_duplicate" });
      const mapped = DISCOUNT_ERRORS[pg.constraint_name ?? ""];
      if (mapped) {
        if (mapped === "conflict.stale") console.error("enrolment discount refused by the database", pgError(err).constraint_name);
        return fail(mapped);
      }
      throw err;
    }
  }
  if (s.status !== "enrolled") {
    await tx
      .update(student)
      .set({ status: "enrolled", leavingReason: null, leavingNote: null })
      .where(eq(student.id, s.id));
  }
  // The student's lead (if any) moves to "enrolled" in the same transaction, with its history
  // row (issue #108 AC4). The student is locked above; the lead is locked inside.
  await markLeadEnrolled({ tx, request: deps.request, now: deps.now }, s.id);
  await writeAudit(tx, {
    action: "enrolment.created",
    entityType: "enrolment",
    entityId: e.id,
    branchId: s.branchId,
    metadata: {
      studentId: s.id,
      courseId: c.id,
      salespersonUserId: input.salespersonUserId,
      purchasedCount: e.sessionsPurchased,
      startDate: input.startDate,
      priceSet: true,
      listPriceVnd: fee,
      agreedPriceVnd: agreed,
      promotionIds: lines.flatMap((l) => (l.promotionId ? [l.promotionId] : [])),
      voucherIds: lines.flatMap((l) => (l.voucherId ? [l.voucherId] : [])),
      discountVnd,
      priceOverridden: reasonCode !== null,
      ...(reasonCode ? { reasonCode } : {}),
      previousStatus: s.status,
      duplicateOverridden: duplicate,
      overdueOverridden,
    },
    request: deps.request,
  });
  return ok({ id: e.id, studentId: s.id });
}
