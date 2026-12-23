import type { Clash } from "@/features/clashes/types";

type Report = { clashes: Clash[] } & Record<string, unknown>;

/** The server's "roster already over the room, room kept" warning (defaults row 24). */
const isKeptOver = (c: Clash) => c.kind === "capacity" && c.severity === "warning" && c.roomCapacity !== null && c.count > c.roomCapacity;

/**
 * #553: the form's "maximum above the room" warning and the server's "roster over the room" warning are one
 * message when both apply. Returns the highest head count among the server warnings (days can differ, for
 * example a make-up guest) and the report without those lines; a blocking refusal stays in the panel.
 */
export function mergeCapacityWarning<R extends Report>(overRoom: boolean, report: R | null): { keptOverCount: number | null; panelReport: R | null } {
  if (!report || !overRoom) return { keptOverCount: null, panelReport: report };
  const kept = report.clashes.filter(isKeptOver);
  if (kept.length === 0) return { keptOverCount: null, panelReport: report };
  const keptOverCount = Math.max(...kept.map((c) => (c.kind === "capacity" ? c.count : 0)));
  return { keptOverCount, panelReport: { ...report, clashes: report.clashes.filter((c) => !isKeptOver(c)) } };
}
