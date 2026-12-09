// Teacher pay rates (issue #141, slice C; defaults rows 13 and 64): the input schemas of the server
// actions and the pure rules the screen and the service share. No I/O: imported by the client views
// and the service. The database (migrations 0087 and 0089) is the real control.
//
// A rate is per session or per hour, whole VND, for the teacher's general work, one level or one
// course, at one branch, from a day (`YYYY-MM-DD`, the center's local day). There is no end day: a
// change of pay is a new rate from a later day (the old row stays as history).
import { z } from "zod";
import { PAY_RATE_UNITS } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";

export { PAY_RATE_UNITS };

/** Largest amount of pay_rate_amount_check. */
export const MAX_RATE_VND = 999_999_999_999;
export const MAX_RATE_BRANCHES = 50;
export const MAX_LEVEL_LENGTH = 50;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day as an ISO date (`2026-02-30` is not one). */
export function isIsoDay(value: string): boolean {
  const m = DAY_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const day = z.string().refine(isIsoDay, "validation.invalid");
const unit = z.enum(PAY_RATE_UNITS, "validation.invalid");
const amount = z.int("validation.invalid").min(1, "validation.invalid").max(MAX_RATE_VND, "validation.invalid");
const level = z
  .string()
  .transform((v) => v.normalize("NFC").trim())
  .refine((v) => v.length >= 1 && v.length <= MAX_LEVEL_LENGTH, "validation.invalid");

/** A rate's scope as sent: a course, a level, or neither (general); never both. */
const scopeShape = {
  courseId: z.uuid().nullable().optional(),
  level: level.nullable().optional(),
};
const oneScope = (v: { courseId?: string | null; level?: string | null }) => !(v.courseId && v.level);

export const draftRateSchema = z
  .strictObject({ unit, amountVnd: amount, effectiveFrom: day, ...scopeShape })
  .refine(oneScope, { path: ["level"], message: "validation.invalid" });
export type DraftRate = z.input<typeof draftRateSchema>;

export const createRatesSchema = z
  .strictObject({
    teacherId: z.uuid(),
    /** The branches to write one row at each, or "all": the caller's write branches the teacher teaches at. */
    branchIds: z.union([z.array(z.uuid()).min(1, "validation.required").max(MAX_RATE_BRANCHES, "validation.invalid"), z.literal("all")]),
    unit,
    amountVnd: amount,
    effectiveFrom: day,
    ...scopeShape,
  })
  .refine(oneScope, { path: ["level"], message: "validation.invalid" });
export type CreateRatesRequest = z.input<typeof createRatesSchema>;

export const updateRateSchema = z.strictObject({
  rateId: z.uuid(),
  version: z.int().min(0),
  unit,
  amountVnd: amount,
  effectiveFrom: day,
});
export type UpdateRateRequest = z.input<typeof updateRateSchema>;

export const deleteRateSchema = z.strictObject({ rateId: z.uuid(), version: z.int().min(0) });

export const listRatesSchema = z.strictObject({ teacherId: z.uuid(), branchId: z.uuid().optional() });

export const previewRateSchema = z.strictObject({
  teacherId: z.uuid(),
  branchId: z.uuid(),
  /** NULL = a session of a course with no course-specific rate (general and level rates only). */
  courseId: z.uuid().nullable(),
  day,
  /** Write roles only: the form's unsaved rate, inserted in a savepoint and rolled back. */
  draft: draftRateSchema.optional(),
});
export type PreviewRateRequest = z.input<typeof previewRateSchema>;

// ---------------------------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------------------------

export type RateScope = "course" | "level" | "general";

export const scopeOf = (r: { courseId: string | null; level: string | null }): RateScope => (r.courseId ? "course" : r.level ? "level" : "general");

/** Days before `a` compared with `b` (ISO dates compare as text). */
export const isOnOrBefore = (a: string, b: string): boolean => a <= b;

/**
 * The screen warns when a rate would start on or before the end of an approved pay period: approved
 * statements keep the amounts they copied, drafts and later periods pick the rate up when recalculated
 * (issue #141, AC3). Null when there is no approved period.
 */
export function startsInApprovedPeriod(effectiveFrom: string, lastApprovedEnd: string | null): boolean {
  return lastApprovedEnd !== null && isOnOrBefore(effectiveFrom, lastApprovedEnd);
}

// ---------------------------------------------------------------------------------------------
// The screen's drafts
// ---------------------------------------------------------------------------------------------

/** The add form as typed. `scope` picks which of courseId / level is used. */
export type RateDraft = {
  scope: RateScope;
  courseId: string;
  level: string;
  unit: (typeof PAY_RATE_UNITS)[number];
  amount: string;
  effectiveFrom: string;
};

export const emptyRateDraft = (today: string): RateDraft => ({ scope: "general", courseId: "", level: "", unit: "per_session", amount: "", effectiveFrom: today });

export type RateParse =
  | { ok: true; rate: { unit: RateDraft["unit"]; amountVnd: number; effectiveFrom: string; courseId: string | null; level: string | null } }
  | { ok: false; errors: Record<string, ErrorCode> };

/** Field keys: `amount`, `effectiveFrom`, `courseId`, `level`. */
export function parseRateDraft(d: RateDraft): RateParse {
  const errors: Record<string, ErrorCode> = {};
  const amountVnd = d.amount.trim() === "" ? null : parseVnd(d.amount);
  if (amountVnd === null || amountVnd < 1 || amountVnd > MAX_RATE_VND) errors.amount = d.amount.trim() === "" ? "validation.required" : "validation.invalid";
  if (d.effectiveFrom.trim() === "") errors.effectiveFrom = "validation.required";
  else if (!isIsoDay(d.effectiveFrom)) errors.effectiveFrom = "validation.invalid";
  if (d.scope === "course" && !d.courseId) errors.courseId = "validation.required";
  if (d.scope === "level" && !d.level.trim()) errors.level = "validation.required";
  if (Object.keys(errors).length || amountVnd === null) return { ok: false, errors };
  return {
    ok: true,
    rate: {
      unit: d.unit,
      amountVnd,
      effectiveFrom: d.effectiveFrom,
      courseId: d.scope === "course" ? d.courseId : null,
      level: d.scope === "level" ? d.level.trim() : null,
    },
  };
}
