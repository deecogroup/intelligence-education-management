// Pure rules of the availability editor (issue #103): what a week must look like, and when a range
// at one branch clashes with a range at another. No I/O; ./service.ts reads and writes.
import type { AvailabilityDay, ElsewhereRow, LocalTime, OtherBranchClash, TimeRange, Weekday } from "./types";
import { MAX_RANGES_PER_DAY } from "./types";

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutes after midnight of `HH:MM` (also `HH:MM:SS`, and `24:00`). */
export function minutesOf(t: LocalTime): number {
  const [h, m] = t.split(":");
  return Number(h) * 60 + Number(m);
}

export type WeekProblem = { field: string; code: "availability.ranges_overlap" | "availability.day_conflict" | "validation.invalid" };

/**
 * The first problem of a week, or null. Weekdays are unique: the same weekday twice is a day
 * conflict when one entry is a day off and the other has ranges (a day cannot be both), else
 * invalid. A day has 1 to MAX_RANGES_PER_DAY ranges, each `end > start`, none overlapping
 * (back to back is fine).
 */
export function validateWeek(days: readonly AvailabilityDay[]): WeekProblem | null {
  const seen = new Map<number, number>();
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    const first = seen.get(d.weekday);
    if (first !== undefined) {
      return { field: `days.${i}`, code: days[first].kind !== d.kind ? "availability.day_conflict" : "validation.invalid" };
    }
    seen.set(d.weekday, i);
  }
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    if (d.kind === "day_off") continue;
    if (d.ranges.length < 1 || d.ranges.length > MAX_RANGES_PER_DAY) return { field: `days.${i}.ranges`, code: "validation.invalid" };
    for (let j = 0; j < d.ranges.length; j++) {
      const r = d.ranges[j];
      if (!TIME_PATTERN.test(r.start) || !TIME_PATTERN.test(r.end) || minutesOf(r.end) <= minutesOf(r.start)) {
        return { field: `days.${i}.ranges.${j}`, code: "validation.invalid" };
      }
    }
    const sorted = [...d.ranges].sort((a, b) => minutesOf(a.start) - minutesOf(b.start));
    for (let j = 1; j < sorted.length; j++) {
      if (minutesOf(sorted[j].start) < minutesOf(sorted[j - 1].end)) return { field: `days.${i}.ranges`, code: "availability.ranges_overlap" };
    }
  }
  return null;
}

/**
 * Whether two time ranges of one teacher at DIFFERENT branches clash: they overlap, or the gap
 * between them is less than `bufferMinutes` (exactly the buffer is allowed). `travel` is true for
 * the second case. Same semantics as teacherConflict() in the clash checker, on local times.
 */
export function rangeConflict(a: TimeRange, b: TimeRange, bufferMinutes: number): null | { travel: boolean } {
  const [as, ae, bs, be] = [minutesOf(a.start), minutesOf(a.end), minutesOf(b.start), minutesOf(b.end)];
  if (as < be && bs < ae) return { travel: false };
  const gap = as >= be ? as - be : bs - ae;
  return gap < bufferMinutes ? { travel: true } : null;
}

/** Whether two validity windows `[from, to]` (to null = open) share a day. `YYYY-MM-DD` compares as text. */
export function datesIntersect(aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean {
  return (bTo === null || aFrom <= bTo) && (aTo === null || bFrom <= aTo);
}

/** The new week's ranges (valid from `validFrom` on) that clash with the teacher's ranges at other branches (AC2). */
export function otherBranchClashes(
  days: readonly AvailabilityDay[],
  validFrom: string,
  elsewhere: readonly ElsewhereRow[],
  bufferMinutes: number,
): OtherBranchClash[] {
  const out: OtherBranchClash[] = [];
  for (const d of days) {
    if (d.kind !== "available") continue;
    for (const r of d.ranges) {
      for (const e of elsewhere) {
        if (e.weekday !== d.weekday || !datesIntersect(validFrom, null, e.validFrom, e.validTo)) continue;
        const other = { start: e.startTime.slice(0, 5), end: e.endTime.slice(0, 5) };
        const verdict = rangeConflict(r, other, bufferMinutes);
        if (verdict) {
          out.push({
            weekday: d.weekday,
            start: r.start,
            end: r.end,
            other: { branchId: e.branchId, ...other, validFrom: e.validFrom, validTo: e.validTo },
            travel: verdict.travel,
          });
        }
      }
    }
  }
  return out;
}

export type AvailabilityRowInput = { weekday: number; kind: "available" | "day_off"; startTime: string | null; endTime: string | null };

/** The rows of a week: one per range, one per day off (no times). */
export function toRows(days: readonly AvailabilityDay[]): AvailabilityRowInput[] {
  return days.flatMap((d): AvailabilityRowInput[] =>
    d.kind === "day_off"
      ? [{ weekday: d.weekday, kind: "day_off", startTime: null, endTime: null }]
      : [...d.ranges].sort((a, b) => minutesOf(a.start) - minutesOf(b.start)).map((r) => ({ weekday: d.weekday, kind: "available", startTime: r.start, endTime: r.end })),
  );
}

type StoredRow = { weekday: number; kind: "available" | "day_off"; startTime: string | null; endTime: string | null };

/** Rows of one plan back into days (a day off wins; ranges sorted by start). */
export function rowsToDays(rows: readonly StoredRow[]): AvailabilityDay[] {
  const byDay = new Map<number, { off: boolean; ranges: TimeRange[] }>();
  for (const r of rows) {
    const d = byDay.get(r.weekday) ?? { off: false, ranges: [] };
    if (r.kind === "day_off") d.off = true;
    else if (r.startTime !== null && r.endTime !== null) d.ranges.push({ start: r.startTime.slice(0, 5), end: r.endTime.slice(0, 5) });
    byDay.set(r.weekday, d);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([weekday, d]): AvailabilityDay[] =>
      d.off
        ? [{ weekday: weekday as Weekday, kind: "day_off" }]
        : d.ranges.length
          ? [{ weekday: weekday as Weekday, kind: "available", ranges: d.ranges.sort((a, b) => minutesOf(a.start) - minutesOf(b.start)) }]
          : [],
    );
}

export type DatedRow = StoredRow & { validFrom: string; validTo: string | null };

/**
 * The rows in force after a save from `validFrom`: rows that start on or after it are replaced,
 * rows that started earlier and are still valid on that day end the day before, the new week is
 * added open-ended. `dayBefore` is `validFrom - 1 day`. Used for the conflict list (AC4) before
 * and after the write, so the two cannot differ.
 */
export function effectiveRows(existing: readonly DatedRow[], validFrom: string, dayBefore: string, days: readonly AvailabilityDay[]): DatedRow[] {
  const kept = existing
    .filter((r) => r.validFrom < validFrom)
    .map((r) => (r.validTo === null || r.validTo >= validFrom ? { ...r, validTo: dayBefore } : r));
  return [...kept, ...toRows(days).map((r) => ({ ...r, validFrom, validTo: null }))];
}
