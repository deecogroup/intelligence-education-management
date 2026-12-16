// Voucher codes (issue #148, slice D; architecture.md "Migrated: voucher discount lines"; defaults rows
// 56, 142): input schemas of the server actions and the pure rules the screen and the service share. No
// I/O: imported by the client form and the service. The database (migrations 0055 and 0148) is the real
// control; these checks give the field-level answers.
//
// A code is stored upper-case (voucher_guard): 3-32 of A-Z, 0-9 and inner "-". Percent is basis points
// (1250 = 12,5 %), money whole VND, the expiry a calendar day in the center's zone (inclusive, required).
import { z } from "zod";
import { PROMOTION_DISCOUNT_TYPES, VOUCHER_CODE_PATTERN, type PromotionDiscountType } from "@/db/schema";
import { isIsoDate, MAX_PROMOTION_VND, MAX_USAGE_LIMIT, parsePercentTyped } from "@/features/promotions/form";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";

export { PROMOTION_DISCOUNT_TYPES };
export type { PromotionDiscountType };

/** Most codes one form creates (one transaction, one audit entry per code). */
export const MAX_VOUCHER_BATCH = 100;
/** Default number of uses of a code (defaults row 142). */
export const DEFAULT_VOUCHER_USAGE_LIMIT = 1;

const CODE_RE = new RegExp(VOUCHER_CODE_PATTERN);
/** A typed code as stored: trimmed and upper-cased, like voucher_guard does. */
export const normalizeVoucherCode = (raw: string): string => raw.trim().toUpperCase();
export const isValidVoucherCode = (code: string): boolean => CODE_RE.test(code);

export const voucherStates = ["active", "expired", "used_up", "withdrawn"] as const;
export type VoucherState = (typeof voucherStates)[number];
export const VOUCHER_STATE_FILTERS = ["all", ...voucherStates] as const;

/** A voucher's state today (tenant calendar): withdrawn, then expired (the expiry day itself still counts), then used up. */
export function voucherState(v: { status: "active" | "withdrawn"; expiresOn: string; usageLimit: number; usedCount: number }, today: string): VoucherState {
  if (v.status === "withdrawn") return "withdrawn";
  if (today > v.expiresOn) return "expired";
  if (v.usedCount >= v.usageLimit) return "used_up";
  return "active";
}

const day = z.string().refine(isIsoDate, "validation.invalid");

export const createVouchersSchema = z
  .strictObject({
    branchId: z.uuid(),
    /** The codes typed, one per entry. Absent: `count` random codes are made. */
    codes: z.array(z.string().max(64, "voucher.code_invalid")).min(1, "validation.required").max(MAX_VOUCHER_BATCH, "validation.invalid").optional(),
    /** How many random codes to make (with `prefix`, optional). */
    count: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_VOUCHER_BATCH, "validation.invalid").optional(),
    prefix: z.string().trim().max(16, "voucher.code_invalid").optional(),
    discountType: z.enum(PROMOTION_DISCOUNT_TYPES),
    /** Basis points, when discountType is percent. */
    percentBp: z.int("validation.invalid").min(1, "validation.invalid").max(10000, "promotion.percent_over").nullable(),
    amountVnd: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_PROMOTION_VND, "validation.invalid").nullable(),
    /** Required: a voucher without an expiry is not allowed (defaults row 142). */
    expiresOn: day,
    usageLimit: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_USAGE_LIMIT, "validation.invalid").default(DEFAULT_VOUCHER_USAGE_LIMIT),
  })
  .superRefine((v, ctx) => {
    const add = (path: string, message: ErrorCode) => ctx.addIssue({ code: "custom", path: [path], message });
    if ((v.codes === undefined) === (v.count === undefined)) add("codes", "validation.required");
    if (v.discountType === "percent") {
      if (v.percentBp === null) add("percentBp", "validation.required");
      if (v.amountVnd !== null) add("amountVnd", "validation.invalid");
    } else {
      if (v.amountVnd === null) add("amountVnd", "validation.required");
      if (v.percentBp !== null) add("percentBp", "validation.invalid");
    }
    if (v.prefix && !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(v.prefix)) add("prefix", "voucher.code_invalid");
  });
export type CreateVouchersInput = z.input<typeof createVouchersSchema>;

export const voucherChangeSchema = z.strictObject({ voucherId: z.uuid(), version: z.int().min(0) });
export const listVouchersSchema = z.strictObject({ branchId: z.uuid().optional() });

/** The first issue's code per field, for the form (`fields` of a `validation.invalid` answer). */
export function voucherFieldErrors(error: { issues: { path: PropertyKey[]; message: string }[] }): Record<string, ErrorCode> {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = i.path.map(String)[0];
    if (!key || fields[key]) continue;
    fields[key] = /^(promotion\.[a-z_]+|voucher\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message) ? (i.message as ErrorCode) : "validation.invalid";
  }
  return fields;
}

// ---------------------------------------------------------------------------------------------
// The form's draft
// ---------------------------------------------------------------------------------------------

export type VoucherDraft = {
  branchId: string;
  /** "typed": the codes below, one per line; "generated": `count` random codes. */
  mode: "typed" | "generated";
  codes: string;
  count: string;
  prefix: string;
  discountType: PromotionDiscountType;
  percent: string;
  amount: string;
  expiresOn: string;
  usageLimit: string;
};

export const emptyVoucherDraft = (branchId: string): VoucherDraft => ({
  branchId,
  mode: "typed",
  codes: "",
  count: "10",
  prefix: "",
  discountType: "percent",
  percent: "",
  amount: "",
  expiresOn: "",
  usageLimit: String(DEFAULT_VOUCHER_USAGE_LIMIT),
});

export type VoucherParse = { ok: true; body: CreateVouchersInput } | { ok: false; errors: Record<string, ErrorCode> };

/** Reads the typed form into the action's input; field errors by key. The server checks everything again. */
export function parseVoucherDraft(d: VoucherDraft): VoucherParse {
  const errors: Record<string, ErrorCode> = {};
  let codes: string[] | undefined;
  let count: number | undefined;
  if (d.mode === "typed") {
    codes = d.codes.split(/[\s,;]+/).map(normalizeVoucherCode).filter((c) => c !== "");
    if (codes.length === 0) errors.codes = "validation.required";
    else if (codes.length > MAX_VOUCHER_BATCH) errors.codes = "validation.invalid";
    else if (codes.some((c) => !isValidVoucherCode(c))) errors.codes = "voucher.code_invalid";
    else if (new Set(codes).size !== codes.length) errors.codes = "voucher.code_taken";
  } else {
    count = /^\d{1,4}$/.test(d.count.trim()) ? Number(d.count.trim()) : NaN;
    if (!Number.isInteger(count) || count < 1 || count > MAX_VOUCHER_BATCH) errors.count = "validation.invalid";
  }
  let percentBp: number | null = null;
  let amountVnd: number | null = null;
  if (d.discountType === "percent") {
    const bp = d.percent.trim() === "" ? null : parsePercentTyped(d.percent);
    if (bp === null) errors.percentBp = d.percent.trim() === "" ? "validation.required" : "validation.invalid";
    else if (bp < 1) errors.percentBp = "validation.invalid";
    else if (bp > 10000) errors.percentBp = "promotion.percent_over";
    else percentBp = bp;
  } else {
    const n = d.amount.trim() === "" ? null : parseVnd(d.amount);
    if (n === null) errors.amountVnd = d.amount.trim() === "" ? "validation.required" : "validation.invalid";
    else if (n < 1 || n > MAX_PROMOTION_VND) errors.amountVnd = "validation.invalid";
    else amountVnd = n;
  }
  if (d.expiresOn === "") errors.expiresOn = "validation.required";
  else if (!isIsoDate(d.expiresOn)) errors.expiresOn = "validation.invalid";
  const limit = d.usageLimit.trim() === "" ? DEFAULT_VOUCHER_USAGE_LIMIT : /^\d{1,7}$/.test(d.usageLimit.trim()) ? Number(d.usageLimit.trim()) : NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_USAGE_LIMIT) errors.usageLimit = "validation.invalid";
  if (d.mode === "generated" && d.prefix.trim() !== "" && !/^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/.test(d.prefix.trim())) errors.prefix = "voucher.code_invalid";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      branchId: d.branchId,
      ...(codes ? { codes } : { count, ...(d.prefix.trim() ? { prefix: d.prefix.trim() } : {}) }),
      discountType: d.discountType,
      percentBp,
      amountVnd,
      expiresOn: d.expiresOn,
      usageLimit: limit,
    },
  };
}
