// Display of a leave range (issue #104): dates as dd/MM/yyyy, local times as HH:MM, nothing converted.
import { formatDate, formatDateRange } from "@/lib/format/date";
import type { LeaveRange } from "./types";

/** `07/12 – 09/12/2026` for whole days; `07/12/2026 08:00–11:30` for part of one day; `07/12/2026 13:00 – 09/12/2026` otherwise. */
export function leaveRangeText(r: LeaveRange): string {
  if (r.startsTime === null && r.endsTime === null) return formatDateRange(r.startsOn, r.endsOn);
  if (r.startsOn === r.endsOn && r.startsTime !== null && r.endsTime !== null) return `${formatDate(r.startsOn)} ${r.startsTime}–${r.endsTime}`;
  const from = r.startsTime ? `${formatDate(r.startsOn)} ${r.startsTime}` : formatDate(r.startsOn);
  const to = r.endsTime ? `${formatDate(r.endsOn)} ${r.endsTime}` : formatDate(r.endsOn);
  return `${from} – ${to}`;
}

/** The local day (`dd/MM/yyyy`) and start and end times (`HH:MM`) of a session instant pair, in the tenant zone (#105). */
export function sessionWhen(startsAt: string, endsAt: string, timeZone: string): { date: string; start: string; end: string } {
  const time = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(startsAt));
  return { date: formatDate(day), start: time(startsAt), end: time(endsAt) };
}

/** A local day `dd/MM/yyyy` of an instant, in the tenant zone. */
export function dayInZone(iso: string, timeZone: string): string {
  return formatDate(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));
}
