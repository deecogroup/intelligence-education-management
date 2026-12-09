// Commission rules (issue #151, defaults rows 9, 36, 66, 144, 145): the input schemas of the server
// actions and the pure rules the screen and the service share. No I/O: imported by the client
// view and the service. The database (migrations 0055 and 0057) is the real control.
//
// Months are the first day of the month as an ISO calendar date (`2026-12-01`), as stored. Percent is
// kept as basis points (1250 = 12,5 %); the screen takes up to two decimals and converts with
// integer arithmetic only. Money is whole VND. The commission amounts shown in the preview come
// from the database function app_commission_preview, never from arithmetic here.
import { z } from "zod";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";

export const RULE_KINDS = ["percent", "fixed_per_enrolment", "tier_bonus"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** `any` = every enrolment; `new` and `renewal` are the optional filter (defaults row 66, still an owner decision). */
export const ENROLMENT_KINDS = ["any", "new", "renewal"] as const;
export type EnrolmentKind = (typeof ENROLMENT_KINDS)[number];

/** Enrolment kinds a preview can use (the sample payment is one or the other). */
export const PREVIEW_ENROLMENT_KINDS = ["new", "renewal"] as const;

/** Largest amount of the commission_rule_shape_check. */
export const MAX_RULE_VND = 999_999_999_999;
export const MAX_TIERS = 20;
export const MAX_BRANCHES = 50;

export const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])-01$/;
const month = z.string().regex(MONTH_RE, "validation.invalid");
const vnd = (min: number) => z.int("validation.invalid").min(min, "validation.invalid").max(MAX_RULE_VND, "validation.invalid");
const bp = z.int("validation.invalid").min(1, "validation.invalid").max(10000, "validation.invalid");

const percentRule = z.strictObject({
  kind: z.literal("percent"),
  courseId: z.uuid().nullable(),
  enrolmentKind: z.enum(ENROLMENT_KINDS),
  percentBp: bp,
});
const fixedRule = z.strictObject({
  kind: z.literal("fixed_per_enrolment"),
  courseId: z.uuid().nullable(),
  enrolmentKind: z.enum(ENROLMENT_KINDS),
  amountVnd: vnd(1),
});
/** A tier set: every tier starts the same month; each pays a percent of the whole month revenue or a fixed bonus. */
const tierRule = z.strictObject({
  kind: z.literal("tier_bonus"),
  tiers: z
    .array(
      z.strictObject({
        thresholdVnd: vnd(0),
        percentBp: bp.nullable(),
        amountVnd: vnd(1).nullable(),
      }),
    )
    .min(1, "validation.required")
    .max(MAX_TIERS, "validation.invalid"),
});
export const ruleBodySchema = z.discriminatedUnion("kind", [percentRule, fixedRule, tierRule]);
export type RuleBody = z.infer<typeof ruleBodySchema>;

export const draftRuleSchema = z.strictObject({
  fromMonth: month,
  /** Same-scope rules the new one replaces: ended the month before it starts (or deleted when unused and not yet started). */
  replaceRuleIds: z.array(z.uuid()).max(200).optional(),
  rule: ruleBodySchema,
});
export type DraftRuleRequest = z.input<typeof draftRuleSchema>;

export const createRulesSchema = draftRuleSchema.extend({
  /** One row is written per branch ("all branches" lists every branch). */
  branchIds: z.array(z.uuid()).min(1, "validation.required").max(MAX_BRANCHES, "validation.invalid"),
});
export type CreateRulesRequest = z.input<typeof createRulesSchema>;

export const endRuleSchema = z.strictObject({
  ruleId: z.uuid(),
  version: z.int().min(0),
  /** The first month the rule no longer applies; it is stored as the month before. */
  endsFromMonth: month,
});

export const deleteRuleSchema = z.strictObject({
  ruleId: z.uuid(),
  version: z.int().min(0),
});

export const listRulesSchema = z.strictObject({
  branchId: z.uuid().optional(),
  includeEnded: z.boolean().optional(),
});

export const previewSchema = z.strictObject({
  branchId: z.uuid(),
  month,
  /** NULL = a course no course-specific rule names. */
  courseId: z.uuid().nullable(),
  enrolmentKind: z.enum(PREVIEW_ENROLMENT_KINDS),
  amountVnd: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_RULE_VND, "validation.invalid"),
  /** The enrolment has earned no fixed amount yet. */
  firstPayment: z.boolean(),
  /** The salesperson's revenue so far in the month, this payment included (for the tier bonus). */
  monthRevenueVnd: z.int("validation.invalid").min(0, "validation.invalid").max(MAX_RULE_VND, "validation.invalid"),
  /** Owner only: preview a rule before saving it (written in a savepoint that is rolled back). */
  draft: draftRuleSchema.optional(),
});
export type PreviewRequest = z.input<typeof previewSchema>;

// ---------------------------------------------------------------------------------------------
// Months
// ---------------------------------------------------------------------------------------------

/** The first day of the month of an ISO date or month (`2026-12-17` -> `2026-12-01`). */
export function monthOf(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`;
}

/** The month `n` months after (or before, when negative) `monthIso`. */
export function addMonths(monthIso: string, n: number): string {
  const y = Number(monthIso.slice(0, 4));
  const m = Number(monthIso.slice(5, 7)) - 1 + n;
  const year = y + Math.floor(m / 12);
  const mo = ((m % 12) + 12) % 12;
  return `${String(year).padStart(4, "0")}-${String(mo + 1).padStart(2, "0")}-01`;
}

/** `{ month: "12", year: "2026" }` for the "Tháng {month}/{year}" label. */
export function monthParts(monthIso: string): { month: string; year: string } {
  return { month: String(Number(monthIso.slice(5, 7))), year: monthIso.slice(0, 4) };
}

/** `count` months from `first`, for a month picker. */
export function monthChoices(first: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(first, i));
}

// ---------------------------------------------------------------------------------------------
// Percent and money as typed
// ---------------------------------------------------------------------------------------------

/**
 * Reads a percent typed with up to two decimals (`12`, `12,5`, `12.25`) as basis points. Null when
 * it is not a number, has more than two decimals, or is outside 0,01 to 100. Integer arithmetic only.
 */
export function parsePercentBp(input: string): number | null {
  const text = input.normalize("NFC").trim().replace(/\s*%$/, "").trim();
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const value = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return value >= 1 && value <= 10000 ? value : null;
}

/** Basis points as typed in Vietnamese: `1250` -> `12,5`, `1000` -> `10`. */
export function formatPercentBp(value: number): string {
  const whole = Math.floor(value / 100);
  const frac = String(value % 100).padStart(2, "0").replace(/0+$/, "");
  return frac === "" ? String(whole) : `${whole},${frac}`;
}

// ---------------------------------------------------------------------------------------------
// The screen's drafts
// ---------------------------------------------------------------------------------------------

export type TierDraft = { threshold: string; mode: "percent" | "amount"; value: string };

/** The add-rule form as typed. */
export type RuleDraft = {
  kind: RuleKind;
  /** "" = every course. */
  courseId: string;
  enrolmentKind: EnrolmentKind;
  percent: string;
  amount: string;
  tiers: TierDraft[];
};

export const emptyRuleDraft = (kind: RuleKind = "percent"): RuleDraft => ({
  kind,
  courseId: "",
  enrolmentKind: "any",
  percent: "",
  amount: "",
  tiers: [{ threshold: "", mode: "percent", value: "" }],
});

export type DraftParse = { ok: true; rule: RuleBody } | { ok: false; errors: Record<string, ErrorCode> };

/** Field keys: `percent`, `amount`, `tiers`, `tier.<i>.threshold`, `tier.<i>.value`. */
export function parseRuleDraft(d: RuleDraft): DraftParse {
  const errors: Record<string, ErrorCode> = {};
  if (d.kind === "percent") {
    const value = d.percent.trim() === "" ? null : parsePercentBp(d.percent);
    if (value === null) errors.percent = d.percent.trim() === "" ? "validation.required" : "validation.invalid";
    return Object.keys(errors).length || value === null
      ? { ok: false, errors }
      : { ok: true, rule: { kind: "percent", courseId: d.courseId || null, enrolmentKind: d.enrolmentKind, percentBp: value } };
  }
  if (d.kind === "fixed_per_enrolment") {
    const value = d.amount.trim() === "" ? null : parseVnd(d.amount);
    if (value === null || value < 1 || value > MAX_RULE_VND) errors.amount = d.amount.trim() === "" ? "validation.required" : "validation.invalid";
    return Object.keys(errors).length || value === null
      ? { ok: false, errors }
      : { ok: true, rule: { kind: "fixed_per_enrolment", courseId: d.courseId || null, enrolmentKind: d.enrolmentKind, amountVnd: value } };
  }
  const tiers: { thresholdVnd: number; percentBp: number | null; amountVnd: number | null }[] = [];
  const seen = new Set<number>();
  d.tiers.forEach((t, i) => {
    const threshold = t.threshold.trim() === "" ? null : parseVnd(t.threshold);
    if (threshold === null || threshold > MAX_RULE_VND) errors[`tier.${i}.threshold`] = t.threshold.trim() === "" ? "validation.required" : "validation.invalid";
    else if (seen.has(threshold)) errors[`tier.${i}.threshold`] = "commission_rule.duplicate";
    else seen.add(threshold);
    if (t.mode === "percent") {
      const bpValue = t.value.trim() === "" ? null : parsePercentBp(t.value);
      if (bpValue === null) errors[`tier.${i}.value`] = t.value.trim() === "" ? "validation.required" : "validation.invalid";
      else if (threshold !== null) tiers.push({ thresholdVnd: threshold, percentBp: bpValue, amountVnd: null });
    } else {
      const amount = t.value.trim() === "" ? null : parseVnd(t.value);
      if (amount === null || amount < 1 || amount > MAX_RULE_VND) errors[`tier.${i}.value`] = t.value.trim() === "" ? "validation.required" : "validation.invalid";
      else if (threshold !== null) tiers.push({ thresholdVnd: threshold, percentBp: null, amountVnd: amount });
    }
  });
  if (d.tiers.length === 0) errors.tiers = "validation.required";
  if (d.tiers.length > MAX_TIERS) errors.tiers = "validation.invalid";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, rule: { kind: "tier_bonus", tiers: tiers.sort((a, b) => a.thresholdVnd - b.thresholdVnd) } };
}

/** The sample payment form as typed. */
export type PreviewDraft = {
  branchId: string;
  month: string;
  /** "" = another course (no course-specific rule). */
  courseId: string;
  enrolmentKind: (typeof PREVIEW_ENROLMENT_KINDS)[number];
  amount: string;
  firstPayment: boolean;
  revenue: string;
};

export type PreviewParse =
  | { ok: true; request: Omit<PreviewRequest, "draft"> }
  | { ok: false; errors: Record<string, ErrorCode> };

/** Field keys: `amount`, `revenue`. An empty revenue is read as the payment itself (the month's first payment). */
export function parsePreviewDraft(d: PreviewDraft): PreviewParse {
  const errors: Record<string, ErrorCode> = {};
  const amount = d.amount.trim() === "" ? null : parseVnd(d.amount);
  if (amount === null || amount < 1 || amount > MAX_RULE_VND) errors.amount = d.amount.trim() === "" ? "validation.required" : "validation.invalid";
  let revenue: number | null = amount;
  if (d.revenue.trim() !== "") {
    revenue = parseVnd(d.revenue);
    if (revenue === null || revenue > MAX_RULE_VND) errors.revenue = "validation.invalid";
  }
  if (Object.keys(errors).length || amount === null || revenue === null) return { ok: false, errors };
  return {
    ok: true,
    request: {
      branchId: d.branchId,
      month: d.month,
      courseId: d.courseId || null,
      enrolmentKind: d.enrolmentKind,
      amountVnd: amount,
      firstPayment: d.firstPayment,
      monthRevenueVnd: revenue,
    },
  };
}
