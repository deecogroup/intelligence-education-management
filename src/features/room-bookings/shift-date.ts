// Moves an overnight booking's end date by the same number of days as its start date (issue #515).
// Dates are calendar days as 'YYYY-MM-DD'; returns `end` unchanged when any of the three is not a complete date.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function utcDay(s: string): number | null {
  if (!DAY.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) ? null : t;
}

export function followStartDate(oldStart: string, newStart: string, end: string): string {
  const a = utcDay(oldStart);
  const b = utcDay(newStart);
  const e = utcDay(end);
  if (a === null || b === null || e === null) return end;
  return new Date(e + (b - a)).toISOString().slice(0, 10);
}
