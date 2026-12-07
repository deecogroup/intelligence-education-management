// Calendar dates (glossary "Dates"): stored as plain `YYYY-MM-DD` in the center's calendar and
// never converted between time zones. Display `dd/MM/yyyy`; ranges `07/12/2026 – 13/12/2026`,
// within one year `07/12 – 13/12/2026`.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(iso: string): [string, string, string] {
  const m = ISO_DATE.exec(iso);
  if (!m) throw new Error("not a calendar date");
  return [m[1], m[2], m[3]];
}

/** `2026-12-07` → `07/12/2026`. */
export function formatDate(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${d}/${m}/${y}`;
}

/** One day: `07/12/2026`; same year: `07/12 – 13/12/2026`; otherwise both full dates. */
export function formatDateRange(start: string, end: string): string {
  if (start === end) return formatDate(start);
  const [ys, ms, ds] = parts(start);
  const [ye] = parts(end);
  return ys === ye ? `${ds}/${ms} – ${formatDate(end)}` : `${formatDate(start)} – ${formatDate(end)}`;
}

/** Today's calendar date `YYYY-MM-DD` in `timeZone` (e.g. the center's `Asia/Ho_Chi_Minh`). */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Days from `start` to `end`, both included (`2026-01-01`, `2026-01-01` → 1). */
export function daysInclusive(start: string, end: string): number {
  const ms = Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}
