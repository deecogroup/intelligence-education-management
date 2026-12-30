// Dates and times for display (glossary "Dates"). Components call these instead of formatting
// by hand. Money: ./money.ts.
//
// Calendar dates are plain `YYYY-MM-DD` in the center's calendar and never converted between
// time zones. Display `dd/MM/yyyy`; ranges `07/12/2026 – 13/12/2026`, within one year
// `07/12 – 13/12/2026`.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date `YYYY-MM-DD` as `dd/MM/yyyy`; never converted between time zones. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  const m = ISO_DATE.exec(value);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : value;
}

/** A calendar date `YYYY-MM-DD` as `dd/MM` (calendar headers, glossary "T2 07/12"). */
export function formatDayMonth(value: string): string {
  const m = ISO_DATE.exec(value);
  return m ? `${m[3]}/${m[2]}` : value;
}

/** Two local `HH:mm` times as a range: `18:00–19:30` (en dash, no spaces). */
export function formatTimeRange(start: string, end: string): string {
  return `${start}–${end}`;
}

/** True for a whole local day (`00:00` to `24:00`, or to `00:00` of the next day): shown as "Cả ngày", not as a range. */
export function isAllDay(start: string, end: string): boolean {
  return start === "00:00" && (end === "24:00" || end === "00:00");
}

/** A calendar range. One day: `07/12/2026`; same year: `07/12 – 13/12/2026`; otherwise both full dates. */
export function formatDateRange(start: string, end: string): string {
  if (start === end) return formatDate(start);
  const s = ISO_DATE.exec(start);
  const e = ISO_DATE.exec(end);
  return s && e && s[1] === e[1] ? `${s[3]}/${s[2]} – ${formatDate(end)}` : `${formatDate(start)} – ${formatDate(end)}`;
}

/** A point in time as `dd/MM/yyyy HH:mm` in the tenant's time zone. */
export function formatDateTime(value: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(value)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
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

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** A point in time as the value of `<input type="datetime-local">` (`YYYY-MM-DDTHH:mm`) in `timeZone`. */
export function toLocalInput(value: Date, timeZone: string): string {
  const [d, t] = formatDateTime(value, timeZone).split(" ");
  const [dd, mm, yyyy] = d.split("/");
  return `${yyyy}-${mm}-${dd}T${t}`;
}

/** The instant a `datetime-local` value means in `timeZone`; null when the value is not a valid date and time. */
export function fromLocalInput(value: string, timeZone: string): Date | null {
  const m = LOCAL_INPUT.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (instant: number) => {
    const [dd, tt] = formatDateTime(new Date(instant), timeZone).split(" ");
    const [day, month, year] = dd.split("/").map(Number);
    const [hh, mn] = tt.split(":").map(Number);
    return Date.UTC(year, month - 1, day, hh, mn) - Math.floor(instant / 60000) * 60000;
  };
  let instant = wall - offsetAt(wall);
  instant = wall - offsetAt(instant);
  const result = new Date(instant);
  return Number.isNaN(result.getTime()) || toLocalInput(result, timeZone) !== value ? null : result;
}

/** A UTC instant as HH:mm (24-hour) in the given time zone. */
export function formatTime(value: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(value);
}
