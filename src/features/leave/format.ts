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
