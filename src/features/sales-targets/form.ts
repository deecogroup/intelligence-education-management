// Monthly sales targets (issue #150, slice D): input schemas and the pure rules the screen and the
// service share. No I/O. A month on the wire is `YYYY-MM` (stored as its first day). Money is whole
// VND; enrolments are whole numbers. The database (0055 sales_target_values_check, 0075 guard) is the
// real control; these checks give clean answers first.
import { z } from "zod";
import { addMonths, parseMonth } from "@/features/commission/form";
import type { ErrorCode } from "@/lib/errors";

/** Largest figures of sales_target_values_check. */
export const MAX_TARGET_VND = 999_999_999_999;
export const MAX_TARGET_ENROLMENTS = 100_000;
/** Earliest month a target may be set for, and how many months ahead (defaults row 187). */
export const FIRST_TARGET_MONTH = "2020-01";
export const MAX_MONTHS_AHEAD = 24;

export type SalesTargetFigures = { revenueTargetVnd: number | null; enrolmentTarget: number | null };

const OUT_OF_RANGE: ErrorCode = "sales_target.figure_out_of_range";
const MONTH_INVALID: ErrorCode = "sales_target.month_invalid";

const month = z.string().refine((v) => parseMonth(v) !== null, MONTH_INVALID).transform((v) => parseMonth(v)!);
const revenue = z.number().int(OUT_OF_RANGE).min(0, OUT_OF_RANGE).max(MAX_TARGET_VND, OUT_OF_RANGE).nullable();
const enrolments = z.number().int(OUT_OF_RANGE).min(0, OUT_OF_RANGE).max(MAX_TARGET_ENROLMENTS, OUT_OF_RANGE).nullable();
const person = z.uuid().nullable();
const versionNo = z.number().int().min(1).max(2_000_000_000);

export const listSchema = z.strictObject({ month: z.string().trim().optional(), branchId: z.uuid().optional() });

export const setSchema = z
  .strictObject({
    branchId: z.uuid(),
    month,
    salesUserId: person,
    revenueTargetVnd: revenue,
    enrolmentTarget: enrolments,
    /** null = expect no row yet (create). */
    version: versionNo.nullable(),
  })
  .refine((v) => v.revenueTargetVnd !== null || v.enrolmentTarget !== null, { message: "sales_target.figures_required", path: ["revenueTargetVnd"] });

export const clearSchema = z.strictObject({ branchId: z.uuid(), month, salesUserId: person, version: versionNo });

/** The first specific error code among a zod error's issues, or null (then it is plain `validation.invalid`). */
export function specificCode(error: { issues: { message: string }[] }): ErrorCode | null {
  for (const i of error.issues) if (/^sales_target\.[a-z_]+$/.test(i.message)) return i.message as ErrorCode;
  return null;
}

/** Whether `month` may be edited: from 2020-01 to 24 months after `currentMonth` (row 187: past months stay editable). */
export function monthInWindow(month: string, currentMonth: string): boolean {
  return month >= FIRST_TARGET_MONTH && month <= addMonths(currentMonth, MAX_MONTHS_AHEAD);
}

const sumOf = (values: (number | null)[]): number | null => {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  const total = present.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total)) throw new Error("sales target total is not a safe integer");
  return total;
};

/**
 * The branch total (defaults row 67), figure by figure: `derived` is the sum of the people's figures
 * (null when nobody has that figure); `effective` is the branch's own figure when set, else `derived`.
 */
export function branchTotals(set: SalesTargetFigures, people: readonly SalesTargetFigures[]): { derived: SalesTargetFigures; effective: SalesTargetFigures } {
  const derived: SalesTargetFigures = { revenueTargetVnd: sumOf(people.map((p) => p.revenueTargetVnd)), enrolmentTarget: sumOf(people.map((p) => p.enrolmentTarget)) };
  return {
    derived,
    effective: { revenueTargetVnd: set.revenueTargetVnd ?? derived.revenueTargetVnd, enrolmentTarget: set.enrolmentTarget ?? derived.enrolmentTarget },
  };
}

/** Progress in whole percent (rounded down, may exceed 100); null without a positive target. */
export function progressPercent(actual: number | null, target: number | null): number | null {
  if (actual === null || target === null || target <= 0) return null;
  return Math.floor((actual * 100) / target);
}

/** Reads a typed figure (`1.500.000`); "" is "not set" (null); anything else not whole and non-negative is undefined. */
export function parseFigure(text: string, max: number): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  if (!/^\d{1,3}([.,\s]\d{3})*$|^\d+$/u.test(t)) return undefined;
  const n = Number(t.replace(/[.,\s]/g, ""));
  return Number.isSafeInteger(n) && n <= max ? n : undefined;
}

/** The months the picker offers: 12 months up to and including `current`, 3 ahead, plus the chosen one when outside. */
export function targetPickerMonths(current: string, chosen: string): string[] {
  const list = Array.from({ length: 16 }, (_, i) => addMonths(current, 3 - i));
  return list.includes(chosen) ? list : [...list, chosen].sort().reverse();
}
