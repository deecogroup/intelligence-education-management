// Payroll periods and pay statements (issue #142, slice C; defaults rows 13 and 226): the input schemas of the
// server actions and the pure date rules the screen and the service share. No I/O: imported by the client views
// and the service. The database (migrations 0087 and 0093) is the real control.
//
// A period is a run of calendar days of the center, both ends included, stored as dates (monthly by default,
// row 13; a different start day later is a tenant setting with no migration). Periods never overlap.
import { z } from "zod";
import { PAY_ADJUSTMENT_KINDS, PAYROLL_PERIOD_STATUSES, type PayAdjustmentKind } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";
import { isIsoDay } from "@/features/pay-rates/form";

export { PAY_ADJUSTMENT_KINDS, PAYROLL_PERIOD_STATUSES };
export type { PayAdjustmentKind };

/** payroll_period_dates_check: the period is shorter than 366 days. */
export const MAX_PERIOD_DAYS = 365;

const day = z.string().refine(isIsoDay, "validation.invalid");

const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Days from `a` to `b` (both ISO days), 0 for the same day. */
export const daysBetween = (a: string, b: string): number => Math.round((utc(b) - utc(a)) / 86_400_000);

export const addDays = (isoDay: string, days: number): string => iso(utc(isoDay) + days * 86_400_000);

/** The last day of the month of `isoDay`. */
export function endOfMonth(isoDay: string): string {
  const d = new Date(utc(isoDay));
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
}

/** The first day of the month of `isoDay`. */
export const startOfMonth = (isoDay: string): string => `${isoDay.slice(0, 7)}-01`;

/**
 * The period the form proposes (row 13: monthly): the day after the latest period ends up to the end of that
 * day's calendar month, so a monthly run gives the next calendar month and nothing overlaps. With no period yet,
 * the calendar month of `today`.
 */
export function proposePeriod(latestEndsOn: string | null, today: string): { startsOn: string; endsOn: string } {
  const startsOn = latestEndsOn ? addDays(latestEndsOn, 1) : startOfMonth(today);
  return { startsOn, endsOn: endOfMonth(startsOn) };
}

/** Whether the dates make a valid period: end on or after start, fewer than 366 days. */
export const periodDatesValid = (startsOn: string, endsOn: string): boolean =>
  isIsoDay(startsOn) && isIsoDay(endsOn) && endsOn >= startsOn && daysBetween(startsOn, endsOn) <= MAX_PERIOD_DAYS;

export const createPeriodSchema = z
  .strictObject({ startsOn: day, endsOn: day })
  .refine((v) => !isIsoDay(v.startsOn) || !isIsoDay(v.endsOn) || periodDatesValid(v.startsOn, v.endsOn), {
    path: ["endsOn"],
    message: "payroll.period_dates_invalid",
  });
export type CreatePeriodRequest = z.input<typeof createPeriodSchema>;

/** open <-> in_review, and in_review -> approved (#143: the approver holds every branch, no draft left). */
export const PERIOD_EDITABLE_STATUSES = ["open", "in_review", "approved"] as const;
export const setPeriodStatusSchema = z.strictObject({
  periodId: z.uuid(),
  version: z.int().min(0),
  status: z.enum(PERIOD_EDITABLE_STATUSES, "validation.invalid"),
});
export type SetPeriodStatusRequest = z.input<typeof setPeriodStatusSchema>;

export const deletePeriodSchema = z.strictObject({ periodId: z.uuid(), version: z.int().min(0) });

export const calculatePeriodSchema = z.strictObject({ periodId: z.uuid(), teacherId: z.uuid().optional() });
export type CalculatePeriodRequest = z.input<typeof calculatePeriodSchema>;

export const listStatementsSchema = z.strictObject({ periodId: z.uuid(), branchId: z.uuid().optional() });

export const getStatementSchema = z.strictObject({ periodId: z.uuid(), teacherId: z.uuid() });

export type PeriodDraft = { startsOn: string; endsOn: string };

export type PeriodParse = { ok: true; period: PeriodDraft } | { ok: false; errors: Record<string, ErrorCode> };

/** Field keys: `startsOn`, `endsOn`. */
export function parsePeriodDraft(d: PeriodDraft): PeriodParse {
  const errors: Record<string, ErrorCode> = {};
  if (d.startsOn.trim() === "") errors.startsOn = "validation.required";
  else if (!isIsoDay(d.startsOn)) errors.startsOn = "validation.invalid";
  if (d.endsOn.trim() === "") errors.endsOn = "validation.required";
  else if (!isIsoDay(d.endsOn)) errors.endsOn = "validation.invalid";
  if (!errors.startsOn && !errors.endsOn && !periodDatesValid(d.startsOn, d.endsOn)) errors.endsOn = "payroll.period_dates_invalid";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, period: { startsOn: d.startsOn, endsOn: d.endsOn } };
}

// ---------------------------------------------------------------------------------------------
// Adjustments and approval (issue #143; defaults row 64: bonuses and deductions carry a note)
// ---------------------------------------------------------------------------------------------

/** pay_statement_line_shape_check: an adjustment is a whole VND amount up to 999 999 999 999, never 0. */
export const MAX_ADJUSTMENT_VND = 999_999_999_999;
/** pay_statement_line_note_check. */
export const MAX_ADJUSTMENT_NOTE = 1000;

export const addAdjustmentSchema = z.strictObject({
  periodId: z.uuid(),
  teacherId: z.uuid(),
  branchId: z.uuid(),
  /** The version of the part the screen showed; null when the screen showed no part at that branch yet. */
  statementVersion: z.int().min(0).nullable(),
  kind: z.enum(PAY_ADJUSTMENT_KINDS, "validation.invalid"),
  amountVnd: z.int("validation.invalid").min(1, "validation.invalid").max(MAX_ADJUSTMENT_VND, "validation.invalid"),
  note: z
    .string("validation.required")
    .transform((v) => v.trim())
    .pipe(z.string().min(1, "validation.required").max(MAX_ADJUSTMENT_NOTE, "validation.too_long")),
  /** The line of an approved statement of an earlier period this one corrects (defaults row 212, #317); absent or null: none. */
  correctsLineId: z.uuid("validation.invalid").nullish(),
});
export type AddAdjustmentRequest = z.input<typeof addAdjustmentSchema>;

export const listCorrectableSchema = z.strictObject({ periodId: z.uuid(), teacherId: z.uuid() });

export const removeAdjustmentSchema = z.strictObject({ lineId: z.uuid(), statementVersion: z.int().min(0) });

export const MAX_APPROVE_PARTS = 1000;
export const approveStatementsSchema = z.strictObject({
  parts: z.array(z.strictObject({ statementId: z.uuid(), version: z.int().min(0) })).min(1).max(MAX_APPROVE_PARTS),
});
export type ApproveStatementsRequest = z.input<typeof approveStatementsSchema>;

export const exportPeriodSchema = z.strictObject({ periodId: z.uuid() });

export type AdjustmentDraft = { kind: PayAdjustmentKind; amount: string; note: string; branchId: string };

export type AdjustmentParse =
  | { ok: true; adjustment: { kind: PayAdjustmentKind; amountVnd: number; note: string; branchId: string } }
  | { ok: false; errors: Record<string, ErrorCode> };

/** Field keys: `amount`, `note`, `branchId`. The amount is typed positive; the kind decides the sign on the line. */
export function parseAdjustmentDraft(d: AdjustmentDraft): AdjustmentParse {
  const errors: Record<string, ErrorCode> = {};
  const amountVnd = d.amount.trim() === "" ? null : parseVnd(d.amount);
  if (amountVnd === null || amountVnd < 1 || amountVnd > MAX_ADJUSTMENT_VND) errors.amount = d.amount.trim() === "" ? "validation.required" : "validation.invalid";
  const note = d.note.trim();
  if (note === "") errors.note = "validation.required";
  else if (note.length > MAX_ADJUSTMENT_NOTE) errors.note = "validation.too_long";
  if (d.branchId === "") errors.branchId = "validation.required";
  if (Object.keys(errors).length || amountVnd === null) return { ok: false, errors };
  return { ok: true, adjustment: { kind: d.kind, amountVnd, note, branchId: d.branchId } };
}

/** The kind of an adjustment line from its signed amount (a deduction is stored negative). */
export const adjustmentKindOf = (amountVnd: number | null): PayAdjustmentKind => ((amountVnd ?? 0) < 0 ? "deduction" : "bonus");

/** File names carry the period's days, never a name. */
export const payrollFileName = (kind: "bang-luong" | "phieu-luong", startsOn: string, endsOn: string, ext: "xlsx" | "pdf"): string => `${kind}-${startsOn}_${endsOn}.${ext}`;
