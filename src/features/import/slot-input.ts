// Weekly slots typed by hand in the check step of a classes import (#177): times as people write them
// (`8:00`, `18h30`) turned into the strict `HH:mm` the server takes in `corrections.slots`.
import type { ImportSlot } from "./check";

const TIME = /^(\d{1,2})[:h.](\d{2})$/;

/** `8:00` and `18h30` as `HH:mm`; null when it is not a time. */
export function normalizeTime(value: string): string | null {
  const m = TIME.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** Slots typed in the editor as the strict server shape, or null when a time is unreadable or ends before it starts. */
export function slotsFromEditor(rows: readonly { weekday: string; start: string; end: string }[]): ImportSlot[] | null {
  if (rows.length === 0) return null;
  const out: ImportSlot[] = [];
  for (const r of rows) {
    const startTime = normalizeTime(r.start);
    const endTime = normalizeTime(r.end);
    if (!startTime || !endTime || startTime >= endTime) return null;
    out.push({ weekday: Number(r.weekday), startTime, endTime });
  }
  return out;
}

