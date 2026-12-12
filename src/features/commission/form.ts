// Commission read side (issue #152, slice D; architecture.md "Migrated: commission reversal fix").
// Input schemas and the pure month rules the screens and the service share. No I/O: imported by the
// service and by the pages.
//
// A month is `YYYY-MM`. Lines carry `earned_on`, already a date in the center's time zone, so a
// month filters them by plain date comparison. The unassigned-payments list filters `payment.paid_at`
// (an instant), so its bounds are the UTC instants of local midnight, computed here from the zone.
import { z } from "zod";

export const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MIN_YEAR = 2000;
const MAX_YEAR = 2999;

/** `YYYY-MM` when `value` is a real month of a plausible year, else null. */
export function parseMonth(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = MONTH_RE.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  return year >= MIN_YEAR && year <= MAX_YEAR ? `${m[1]}-${m[2]}` : null;
}

/** The month of a local date (`2026-12-09` -> `2026-12`). */
export const monthOfDate = (date: string): string => date.slice(0, 7);

/** `YYYY-MM` n months after (before when negative) `month`. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** The half-open date range of a month: first day, first day of the next month. */
export function monthDateBounds(month: string): { from: string; toExclusive: string } {
  return { from: `${month}-01`, toExclusive: `${addMonths(month, 1)}-01` };
}

/** Offset of `zone` from UTC, in minutes, at the instant `at`. */
function zoneOffsetMinutes(zone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The UTC instant at which `date` (`YYYY-MM-DD`) starts in `zone`. */
export function localMidnightUtc(date: string, zone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  // Two passes settle the offset when it changes between the guess and the answer.
  let guess = wall - zoneOffsetMinutes(zone, new Date(wall)) * 60_000;
  guess = wall - zoneOffsetMinutes(zone, new Date(guess)) * 60_000;
  return new Date(guess);
}

/** UTC bounds [from, to) of a month in the center's time zone, as ISO strings. */
export function monthUtcBounds(month: string, zone: string): { from: string; to: string } {
  const { from, toExclusive } = monthDateBounds(month);
  return { from: localMidnightUtc(from, zone).toISOString(), to: localMidnightUtc(toExclusive, zone).toISOString() };
}

const optionalMonth = z.string().trim().optional();
const optionalId = z.uuid().optional();
/** Months of a period ending with `month` (the dashboard presets 1, 3, 6, 12; the trend read takes up to 24). Default: 1 for the summary and the lines, 6 for the trend. */
const optionalSpan = z.number().int().min(1).max(24).optional();

/** The half-open date range of the `span` months ending with `month` (span 1 is the month itself). */
export function spanDateBounds(month: string, span = 1): { from: string; toExclusive: string } {
  return { from: monthDateBounds(addMonths(month, 1 - span)).from, toExclusive: monthDateBounds(month).toExclusive };
}

export const summarySchema = z.strictObject({ month: optionalMonth, branchId: optionalId, span: optionalSpan });
export const linesSchema = z.strictObject({ month: optionalMonth, branchId: optionalId, salesUserId: optionalId, span: optionalSpan });
export const unassignedSchema = z.strictObject({ month: optionalMonth, branchId: optionalId });

/**
 * The commission columns a salesperson may see (defaults rows 36 and 167): the rate and the fixed
 * amount of a line are the commission rules, so they follow the setting `commission.sales_see_rules`.
 * Everyone else who reads commission sees them.
 */
export function ruleColumnsVisible(role: string, salesSeeRules: boolean): boolean {
  return role !== "sales" || salesSeeRules;
}
