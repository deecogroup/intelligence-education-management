// Clash rules (issue #100), pure (no I/O): what makes two things clash, the availability warning,
// the capacity severity and the report summary. ./service.ts reads the database and calls these.
// Defaults rows 12 (travel buffer), 24 (capacity), 222-225.
import type { Clash, ClashReport, ClashSeverity } from "./types";

type Placed = { startsAt: Date; endsAt: Date; branchId: string };

/**
 * Whether two things of one teacher clash: they overlap (`[starts, ends)`, so back to back is
 * fine), or they are at different branches with a gap of less than `bufferMinutes` (exactly the
 * buffer is allowed). `travel` is true for the second case.
 */
export function teacherConflict(p: Placed, other: Placed, bufferMinutes: number): null | { travel: boolean } {
  if (p.startsAt < other.endsAt && other.startsAt < p.endsAt) return { travel: false };
  if (p.branchId === other.branchId) return null;
  const gapMs = p.startsAt >= other.endsAt ? p.startsAt.getTime() - other.endsAt.getTime() : other.startsAt.getTime() - p.endsAt.getTime();
  return gapMs < bufferMinutes * 60_000 ? { travel: true } : null;
}

/** One row of `teacher_availability` as the check reads it (times local, `HH:mm` or `HH:mm:ss`). */
export type AvailabilityRow = {
  weekday: number;
  kind: "available" | "day_off";
  startTime: string | null;
  endTime: string | null;
  validFrom: string;
  validTo: string | null;
};

const hhmm = (t: string) => t.slice(0, 5);

/**
 * Availability of a teacher at a branch for a session on a local date, as a warning:
 * `day_off` when a valid day off of that weekday covers the whole day or overlaps the session;
 * else `outside_hours` when the teacher has any valid `available` row and the session does not
 * fit entirely inside one `available` range of that weekday; else null. A teacher with no
 * availability recorded gets no warning (defaults row 225).
 */
export function availabilityProblem(
  rows: readonly AvailabilityRow[],
  s: { date: string; weekday: number; startTime: string; endTime: string },
): null | "day_off" | "outside_hours" {
  const valid = rows.filter((r) => r.validFrom <= s.date && s.date <= (r.validTo ?? s.date));
  const start = hhmm(s.startTime);
  const end = hhmm(s.endTime);
  const dayOff = valid.some(
    (r) =>
      r.kind === "day_off" &&
      r.weekday === s.weekday &&
      (r.startTime === null || r.endTime === null || (hhmm(r.startTime) < end && start < hhmm(r.endTime))),
  );
  if (dayOff) return "day_off";
  const available = valid.filter((r) => r.kind === "available" && r.startTime !== null && r.endTime !== null);
  if (available.length === 0) return null;
  const fits = available.some((r) => r.weekday === s.weekday && hhmm(r.startTime!) <= start && end <= hhmm(r.endTime!));
  return fits ? null : "outside_hours";
}

/**
 * More students than the room holds blocks (nobody exceeds the room, row 24); more than the class
 * maximum but within the room is a warning.
 */
export function capacityClash(
  count: number,
  maxStudents: number | null,
  roomCapacity: number | null,
  /**
   * An edit that keeps the class's room (#311 item 6): a roster that already exceeds the room (for example
   * an import) is warned about, not blocked, so the maximum or the schedule can still be edited. Never set
   * when students are being added or the room changes.
   */
  roomUnchanged = false,
): null | { severity: "block" | "warning" } {
  if (roomCapacity !== null && count > roomCapacity) return { severity: roomUnchanged ? "warning" : "block" };
  if (maxStudents !== null && count > maxStudents) return { severity: "warning" };
  return null;
}

const RANK: Record<ClashSeverity, number> = { block: 0, override: 1, warning: 2 };

/** Order of a report: by start, then severity (block, override, warning), then key, then kind. */
export function sortClashes(clashes: readonly Clash[]): Clash[] {
  return [...clashes].sort(
    (a, b) =>
      a.startsAt.localeCompare(b.startsAt) || RANK[a.severity] - RANK[b.severity] || a.key.localeCompare(b.key) || a.kind.localeCompare(b.kind),
  );
}

export function summarize(clashes: readonly Clash[], canOverride: boolean): Pick<ClashReport, "blocked" | "needsOverride" | "canOverride"> {
  return {
    blocked: clashes.some((c) => c.severity === "block"),
    needsOverride: clashes.some((c) => c.severity === "override"),
    canOverride,
  };
}
