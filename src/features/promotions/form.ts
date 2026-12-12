// Promotion setup (issue #110, slice D; architecture.md "Migrated: promotion setup"; defaults rows 36,
// 56, 126, 191-193): input schemas of the server actions and the pure rules the screen and the
// service share. No I/O: imported by the client form and the service. The database (migrations 0051 and
// 0079) is the real control; these checks give the field-level answers.
//
// Percent is basis points (1250 = 12,5 %), typed with up to two decimals. Money is whole VND. Dates are
// calendar days `YYYY-MM-DD` in the center's time zone (inclusive, defaults row 126).
import { z } from "zod";
import { PROMOTION_NAME_MAX, PROMOTION_STATES, PROMOTION_DISCOUNT_TYPES, PROMOTION_KINDS, type PromotionDiscountType, type PromotionKind, type PromotionState } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";

export { PROMOTION_DISCOUNT_TYPES, PROMOTION_KINDS, PROMOTION_NAME_MAX, PROMOTION_STATES };
export type { PromotionDiscountType, PromotionKind, PromotionState };

/** Early-renewal window: days before the current course's last day (promotion_renewal_window_check). */
export const MAX_RENEWAL_WINDOW_DAYS = 365;

/** Largest amount the `promotion_value_check` allows (exclusive bound 10^12). */
export const MAX_PROMOTION_VND = 999_999_999_999;
/** Largest usage limit (an integer column; kept sane). */
export const MAX_USAGE_LIMIT = 1_000_000;
export const MAX_PROMOTION_BRANCHES = 50;
export const MAX_PROMOTION_COURSES = 500;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A real calendar day (`2026-02-30` is not one). */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}
const day = z.string().refine(isIsoDate, "validation.invalid");

/** Whether a promotion in this state is no longer offered anywhere (nothing but its history remains). */
export const isClosedState = (s: PromotionState): boolean => s === "expired" || s === "used_up" || s === "withdrawn";

export const PROMOTION_STATE_FILTERS = ["all", ...PROMOTION_STATES] as const;

/** The body of a promotion as the form sends it. */
export const promotionBodySchema = z
  .strictObject({
    name: z.string().trim().min(1, "validation.required").max(PROMOTION_NAME_MAX, "validation.too_long"),
    /** Standard, sibling or early renewal (#112). Changeable only while the promotion is a draft. */
    kind: z.enum(PROMOTION_KINDS, "validation.required"),
    /** Early renewal only: 1-365 days; null for the other kinds. */
    renewalWindowDays: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_RENEWAL_WINDOW_DAYS, "validation.invalid").nullable().default(null),
    discountType: z.enum(PROMOTION_DISCOUNT_TYPES),
    /** Basis points, when discountType is percent. Above 10000 (100 %) is refused. */
    percentBp: z.int("validation.invalid").min(1, "validation.invalid").max(10000, "promotion.percent_over").nullable(),
    amountVnd: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_PROMOTION_VND, "validation.invalid").nullable(),
    allCourses: z.boolean(),
    courseIds: z.array(z.uuid()).max(MAX_PROMOTION_COURSES, "validation.invalid"),
    /** "All branches": the caller's open branches at the moment of saving (defaults row 126). */
    allBranches: z.boolean(),
    branchIds: z.array(z.uuid()).max(MAX_PROMOTION_BRANCHES, "validation.invalid"),
    validFrom: day,
    validTo: day.nullable(),
    combinable: z.boolean(),
    /** null = no limit. */
    usageLimit: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_USAGE_LIMIT, "validation.invalid").nullable(),
  })
  .superRefine((v, ctx) => {
    const add = (path: string, message: ErrorCode) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.kind === "early_renewal") {
      if (v.renewalWindowDays === null) add("renewalWindowDays", "validation.required");
    } else if (v.renewalWindowDays !== null) add("renewalWindowDays", "validation.invalid");
    if (v.discountType === "percent") {
      if (v.percentBp === null) add("percentBp", "validation.required");
      if (v.amountVnd !== null) add("amountVnd", "validation.invalid");
    } else {
      if (v.amountVnd === null) add("amountVnd", "validation.required");
      if (v.percentBp !== null) add("percentBp", "validation.invalid");
    }
    if (!v.allCourses && v.courseIds.length === 0) add("courseIds", "promotion.courses_required");
    if (!v.allBranches && v.branchIds.length === 0) add("branchIds", "promotion.branches_required");
    if (v.validTo !== null && v.validTo < v.validFrom) add("validTo", "promotion.dates_invalid");
  });
export type PromotionBody = z.infer<typeof promotionBodySchema>;
export type PromotionBodyInput = z.input<typeof promotionBodySchema>;

/** Create: a branch manager can only send `draft` (the service refuses `active`; the database too). */
export const createPromotionSchema = z.object({ status: z.enum(["draft", "active"]), body: promotionBodySchema });
export type CreatePromotionInput = z.input<typeof createPromotionSchema>;

export const updatePromotionSchema = z.strictObject({ promotionId: z.uuid(), version: z.int().min(0), body: promotionBodySchema });
export const statusChangeSchema = z.strictObject({ promotionId: z.uuid(), version: z.int().min(0) });
export const deletePromotionSchema = statusChangeSchema;

export const listPromotionsSchema = z.strictObject({
  branchId: z.uuid().optional(),
  state: z.enum(PROMOTION_STATES).optional(),
});

export const applicableSchema = z.strictObject({ branchId: z.uuid(), courseId: z.uuid().nullable().optional() });

/** The first issue's code per field, for the form (`fields` of a `validation.invalid` answer). */
export function fieldErrorsOf(error: { issues: { path: PropertyKey[]; message: string }[] }): Record<string, ErrorCode> {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = i.path.map(String).filter((k, n) => !(n === 0 && k === "body")).join(".");
    if (key && !fields[key] && /^(promotion\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
    else if (key && !fields[key]) fields[key] = "validation.invalid";
  }
  return fields;
}

// ---------------------------------------------------------------------------------------------
// Percent and money as typed
// ---------------------------------------------------------------------------------------------

/**
 * Reads a percent typed with up to two decimals (`12`, `12,5`, `12.25`) as basis points. Null when it is
 * not a number or has more than two decimals; 0 and values above 100 are returned as typed so the caller
 * can say "above 100" (values above 100 give > 10000). Integer arithmetic only.
 */
export function parsePercentTyped(input: string): number | null {
  const text = input.normalize("NFC").trim().replace(/\s*%$/, "").trim();
  const m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** Basis points as typed in Vietnamese: `1250` -> `12,5`, `1000` -> `10`. */
export function formatPercentBp(value: number): string {
  const whole = Math.floor(value / 100);
  const frac = String(value % 100).padStart(2, "0").replace(/0+$/, "");
  return frac === "" ? String(whole) : `${whole},${frac}`;
}

// ---------------------------------------------------------------------------------------------
// The form as typed
// ---------------------------------------------------------------------------------------------

export type PromotionDraft = {
  name: string;
  kind: PromotionKind;
  /** Typed days; used for early renewal only. */
  renewalWindowDays: string;
  discountType: PromotionDiscountType;
  percent: string;
  amount: string;
  allCourses: boolean;
  courseIds: string[];
  allBranches: boolean;
  branchIds: string[];
  validFrom: string;
  validTo: string;
  combinable: boolean;
  usageLimit: string;
};

export const emptyPromotionDraft = (today: string, branchIds: string[]): PromotionDraft => ({
  name: "",
  kind: "standard",
  renewalWindowDays: "",
  discountType: "percent",
  percent: "",
  amount: "",
  allCourses: true,
  courseIds: [],
  allBranches: branchIds.length <= 1,
  branchIds: branchIds.length === 1 ? branchIds : [],
  validFrom: today,
  validTo: "",
  combinable: false,
  usageLimit: "",
});

export type DraftParse = { ok: true; body: PromotionBodyInput } | { ok: false; errors: Record<string, ErrorCode> };

/** Field keys: `name`, `renewalWindowDays`, `percentBp`, `amountVnd`, `courseIds`, `branchIds`, `validFrom`, `validTo`, `usageLimit`. */
export function parsePromotionDraft(d: PromotionDraft): DraftParse {
  const errors: Record<string, ErrorCode> = {};
  let percentBp: number | null = null;
  let amountVnd: number | null = null;
  if (d.discountType === "percent") {
    if (d.percent.trim() === "") errors.percentBp = "validation.required";
    else {
      const bp = parsePercentTyped(d.percent);
      if (bp === null || bp < 1) errors.percentBp = "validation.invalid";
      else if (bp > 10000) errors.percentBp = "promotion.percent_over";
      else percentBp = bp;
    }
  } else if (d.amount.trim() === "") errors.amountVnd = "validation.required";
  else {
    const v = parseVnd(d.amount);
    if (v === null || v < 1 || v > MAX_PROMOTION_VND) errors.amountVnd = "validation.invalid";
    else amountVnd = v;
  }
  let renewalWindowDays: number | null = null;
  if (d.kind === "early_renewal") {
    const text = d.renewalWindowDays.trim();
    if (text === "") errors.renewalWindowDays = "validation.required";
    else {
      const n = /^\d{1,4}$/.test(text) ? Number(text) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > MAX_RENEWAL_WINDOW_DAYS) errors.renewalWindowDays = "validation.invalid";
      else renewalWindowDays = n;
    }
  }
  let usageLimit: number | null = null;
  if (d.usageLimit.trim() !== "") {
    const n = /^\d{1,7}$/.test(d.usageLimit.trim()) ? Number(d.usageLimit.trim()) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_USAGE_LIMIT) errors.usageLimit = "validation.invalid";
    else usageLimit = n;
  }
  if (d.name.trim() === "") errors.name = "validation.required";
  else if (d.name.trim().length > PROMOTION_NAME_MAX) errors.name = "validation.too_long";
  if (!isIsoDate(d.validFrom)) errors.validFrom = d.validFrom === "" ? "validation.required" : "validation.invalid";
  if (d.validTo !== "" && !isIsoDate(d.validTo)) errors.validTo = "validation.invalid";
  else if (d.validTo !== "" && isIsoDate(d.validFrom) && d.validTo < d.validFrom) errors.validTo = "promotion.dates_invalid";
  if (!d.allCourses && d.courseIds.length === 0) errors.courseIds = "promotion.courses_required";
  if (!d.allBranches && d.branchIds.length === 0) errors.branchIds = "promotion.branches_required";
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    body: {
      name: d.name.trim(),
      kind: d.kind,
      renewalWindowDays,
      discountType: d.discountType,
      percentBp,
      amountVnd,
      allCourses: d.allCourses,
      courseIds: d.allCourses ? [] : d.courseIds,
      allBranches: d.allBranches,
      branchIds: d.allBranches ? [] : d.branchIds,
      validFrom: d.validFrom,
      validTo: d.validTo === "" ? null : d.validTo,
      combinable: d.combinable,
      usageLimit,
    },
  };
}
