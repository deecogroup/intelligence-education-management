// Announced absences recorded by staff (issue #96): input schemas and pure date helpers.
import { z } from "zod";
import { optionalDate } from "@/features/students/schemas";

/** Longest range one report may cover (a long illness or a family trip); longer = two reports. */
export const MAX_ABSENCE_DAYS = 62;

const requiredDate = optionalDate.pipe(z.string("validation.required"));

export const recordAbsenceSchema = z
  .strictObject({
    studentId: z.uuid(),
    fromDate: requiredDate,
    /** Empty = one day (the from date). */
    toDate: optionalDate.optional(),
    reason: z
      .string()
      .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
      .pipe(z.string().min(1, "validation.required").max(500, "validation.too_long")),
  })
  .transform((v) => ({ ...v, toDate: v.toDate ?? v.fromDate }));
export type RecordAbsenceInput = z.input<typeof recordAbsenceSchema>;

/** `version` is the report as the user saw it: a report widened by a merge since then is stale. */
export const deleteAbsenceSchema = z.strictObject({ id: z.uuid(), studentId: z.uuid(), version: z.number().int().min(1) });

/** Whole days from `a` to `b` (`YYYY-MM-DD`), b − a. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The day before `d` (`YYYY-MM-DD`). */
export function prevDay(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** The day after `d` (`YYYY-MM-DD`). */
export function nextDay(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

type Range = { fromDate: string; toDate: string };

/**
 * AC4: reports that overlap the new range or touch it (end the day before it starts, or start
 * the day after it ends) are merged into one covering all of them.
 */
export function overlapsOrTouches(a: Range, b: Range): boolean {
  return a.fromDate <= nextDay(b.toDate) && b.fromDate <= nextDay(a.toDate);
}

/** The smallest range covering all `ranges`. */
export function cover(ranges: Range[]): Range {
  return {
    fromDate: ranges.map((r) => r.fromDate).sort()[0],
    toDate: ranges
      .map((r) => r.toDate)
      .sort()
      .at(-1)!,
  };
}
