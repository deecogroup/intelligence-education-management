// Suggested Vietnamese public holidays (issue #35 AC4, defaults rows 20 and 82). Pure: no I/O.
//
// Only the holidays on fixed solar dates in the Labour Code (2019, Art. 112) are suggested:
// 1/1, 30/4, 1/5 and 2/9 plus one day next to it (1/9 or 3/9, announced by the government
// each year, so both are offered unticked). Lunar-calendar holidays (Tết, the Hùng Kings'
// commemoration) and substitute days off when a holiday falls on a weekend are entered by the
// owner by hand: they are never computed. Nothing is added until the owner confirms the list.

export const PUBLIC_HOLIDAY_KEYS = [
  "new_year",
  "reunification",
  "labour_day",
  "national_day",
  "national_day_before",
  "national_day_after",
] as const;
export type PublicHolidayKey = (typeof PUBLIC_HOLIDAY_KEYS)[number];

const FIXED: Record<PublicHolidayKey, { month: number; day: number; preselected: boolean }> = {
  new_year: { month: 1, day: 1, preselected: true },
  reunification: { month: 4, day: 30, preselected: true },
  labour_day: { month: 5, day: 1, preselected: true },
  national_day: { month: 9, day: 2, preselected: true },
  // The adjacent National Day holiday: the government picks 1/9 or 3/9 each year.
  national_day_before: { month: 9, day: 1, preselected: false },
  national_day_after: { month: 9, day: 3, preselected: false },
};

export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

export type PublicHolidaySuggestion = {
  key: PublicHolidayKey;
  startDate: string;
  endDate: string;
  /** Ticked when the dialog opens (the owner can untick it). */
  preselected: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** The suggestions for `year`, in calendar order. */
export function publicHolidaySuggestions(year: number): PublicHolidaySuggestion[] {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) throw new RangeError("year out of range");
  return PUBLIC_HOLIDAY_KEYS.map((key) => {
    const f = FIXED[key];
    const date = `${year}-${pad(f.month)}-${pad(f.day)}`;
    return { key, startDate: date, endDate: date, preselected: f.preselected };
  }).sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/**
 * Whether a suggestion is already in the calendar: a center-wide closure covers all of its
 * days. Used to skip duplicates (AC4) and to show them as already added.
 */
export function isCovered(
  s: Pick<PublicHolidaySuggestion, "startDate" | "endDate">,
  closures: readonly { branchId: string | null; startDate: string; endDate: string }[],
): boolean {
  return closures.some((c) => c.branchId === null && c.startDate <= s.startDate && s.endDate <= c.endDate);
}
