// Weekly pattern of a class (issue #37): slot checks and the short summary for lists. Pure, so
// both the server (service.ts) and the class form use it. Times are local wall-clock times in
// the tenant's time zone, `HH:mm`, shown exactly as entered (never converted).

/** One weekly slot: ISO weekday (1 = Monday ... 7 = Sunday), local start and end `HH:mm`. */
export type Slot = { weekday: number; startTime: string; endTime: string };

/** Most weekly slots one class may have (two a day). */
export const MAX_SLOTS = 14;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether `value` is a 24-hour `HH:mm` time. */
export function isTime(value: string): boolean {
  return TIME.test(value);
}

/** `HH:mm` (or the database's `HH:mm:ss`) as `HH:mm`; anything else unchanged. */
export function toHhMm(value: string): string {
  const m = /^(\d{2}):(\d{2})(:\d{2}(\.\d+)?)?$/.exec(value);
  return m ? `${m[1]}:${m[2]}` : value;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export type SlotProblem =
  /** End is not after start (AC3). */
  | { index: number; code: "classes.slot_end_before_start" }
  /** Overlaps an earlier slot of the same class on the same weekday (AC3); `other` is that slot's index. */
  | { index: number; code: "classes.slots_overlap"; other: number };

/**
 * Problems with a class's slots, in slot order (formats are checked by the schema first). Two
 * slots on the same weekday overlap when each starts before the other ends; back to back
 * (18:00–19:30 and 19:30–21:00) is fine.
 */
export function slotProblems(slots: readonly Slot[]): SlotProblem[] {
  const problems: SlotProblem[] = [];
  slots.forEach((s, index) => {
    if (minutes(s.endTime) <= minutes(s.startTime)) {
      problems.push({ index, code: "classes.slot_end_before_start" });
      return;
    }
    const other = slots.findIndex(
      (o, j) =>
        j < index &&
        o.weekday === s.weekday &&
        minutes(o.endTime) > minutes(o.startTime) &&
        minutes(s.startTime) < minutes(o.endTime) &&
        minutes(o.startTime) < minutes(s.endTime),
    );
    if (other >= 0) problems.push({ index, code: "classes.slots_overlap", other });
  });
  return problems;
}

/** Slots by weekday, then start time. */
export function sortSlots<T extends Slot>(slots: readonly T[]): T[] {
  return [...slots].sort((a, b) => a.weekday - b.weekday || minutes(a.startTime) - minutes(b.startTime));
}

/** Whether two patterns are the same set of slots (order ignored). */
export function samePattern(a: readonly Slot[], b: readonly Slot[]): boolean {
  if (a.length !== b.length) return false;
  const key = (s: Slot) => `${s.weekday} ${toHhMm(s.startTime)} ${toHhMm(s.endTime)}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.every((k, i) => k === right[i]);
}

/**
 * Short summary of a pattern for lists: days with the same times are grouped, groups in order
 * of their first day, e.g. "T2, T4 18:00–19:30" or "T3 18:00–19:30; T7 08:00–10:00".
 * `weekdayLabel` gives the short Vietnamese day name (i18n `classes.weekdayShort`).
 */
export function formatPattern(slots: readonly Slot[], weekdayLabel: (weekday: number) => string): string {
  const groups = new Map<string, number[]>();
  for (const s of sortSlots(slots)) {
    const range = `${toHhMm(s.startTime)}–${toHhMm(s.endTime)}`;
    const days = groups.get(range) ?? [];
    if (!days.includes(s.weekday)) days.push(s.weekday);
    groups.set(range, days);
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => a[0] - b[0])
    .map(([range, days]) => `${days.map(weekdayLabel).join(", ")} ${range}`)
    .join("; ");
}
