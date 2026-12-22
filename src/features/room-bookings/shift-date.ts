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

/** The last complete start date and the end date that belonged to it. */
export type DateAnchor = { start: string; end: string };

/**
 * A typed date field emits partial text on every keystroke, so the end date must shift from the last
 * complete start date (and the end date that belonged to it), not from the previous keystroke.
 * Returns the end date to show and the anchor to keep. While `newStart` is incomplete nothing moves.
 */
export function followTypedStart(anchor: DateAnchor | null, newStart: string, currentEnd: string): { end: string; anchor: DateAnchor | null } {
  if (utcDay(newStart) === null) return { end: currentEnd, anchor };
  const base = anchor && utcDay(anchor.start) !== null && utcDay(anchor.end) !== null ? anchor : { start: newStart, end: currentEnd };
  const end = followStartDate(base.start, newStart, base.end);
  return { end, anchor: { start: newStart, end } };
}

/**
 * An end date typed by hand becomes the end date that belongs to the current anchor start.
 * Typed while the start date is half typed, it is the person's own choice: the anchor is dropped so
 * finishing the start date does not shift it.
 */
export function anchorWithEnd(anchor: DateAnchor | null, start: string, end: string): DateAnchor | null {
  if (utcDay(end) === null) return anchor;
  if (utcDay(start) === null) return null;
  if (anchor && utcDay(anchor.start) !== null) return { start: anchor.start, end };
  return utcDay(start) === null ? anchor : { start, end };
}
