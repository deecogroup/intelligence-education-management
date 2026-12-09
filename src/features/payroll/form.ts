// Payroll periods and pay statements (issue #142, slice C; defaults rows 13 and 217): the input schemas of the
// server actions and the pure date rules the screen and the service share. No I/O: imported by the client views
// and the service. The database (migrations 0087 and 0091) is the real control.
//
// A period is a run of calendar days of the center, both ends included, stored as dates (monthly by default,
// row 13; a different start day later is a tenant setting with no migration). Periods never overlap.
import { z } from "zod";
import { PAYROLL_PERIOD_STATUSES } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import { isIsoDay } from "@/features/pay-rates/form";

export { PAYROLL_PERIOD_STATUSES };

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

export const PERIOD_EDITABLE_STATUSES = ["open", "in_review"] as const;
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
