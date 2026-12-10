// Substitute rules (issue #106), pure (no I/O): who is suggested and in which order. ./service.ts
// reads the database and calls these. Defaults rows 12 (travel buffer), 55 (levels), 225, 250.
import { availabilityProblem, teacherConflict, type AvailabilityRow } from "@/features/clashes/rules";
import type { CandidateAvailability, LevelMatch, SubstituteCandidate, TimetableItem } from "./types";

const norm = (v: string) => v.trim().normalize("NFC").toLocaleLowerCase("vi");

/**
 * Whether a teacher teaches the course's level: trimmed, NFC, case-insensitive tags. A teacher with no
 * levels teaches every level (defaults row 55); a course with no level matches every teacher.
 */
export function levelMatch(courseLevel: string | null, teacherLevels: readonly string[]): LevelMatch {
  const course = courseLevel === null ? "" : norm(courseLevel);
  if (course === "") return "no_course_level";
  const tags = teacherLevels.map(norm).filter((t) => t !== "");
  if (tags.length === 0) return "any_level";
  return tags.includes(course) ? "match" : "mismatch";
}

/**
 * Availability verdict from the definer's rows: the rows at the session's branch when the candidate has
 * any valid there, otherwise all their rows; none at all is `not_recorded` (counts as available, row 225).
 */
export function candidateAvailability(
  rows: readonly (AvailabilityRow & { atSessionBranch: boolean })[],
  s: { date: string; weekday: number; startTime: string; endTime: string },
): CandidateAvailability {
  if (rows.length === 0) return "not_recorded";
  const here = rows.filter((r) => r.atSessionBranch);
  const used = here.length > 0 ? here : rows;
  return availabilityProblem(used, s) ?? "available";
}

/**
 * The teacher's items that clash with the session (#100 rule: overlap anywhere, or less than the
 * buffer apart at another branch). Drops replaced slots, cancelled sessions and the session itself.
 * Only `{ otherBranch, travel }` leaves: never what the other item is.
 */
export function candidateClashes(
  session: { id: string; startsAt: Date; endsAt: Date; branchId: string },
  items: readonly TimetableItem[],
  bufferMinutes: number,
): { otherBranch: boolean; travel: boolean }[] {
  const out: { otherBranch: boolean; travel: boolean }[] = [];
  for (const i of items) {
    if (i.kind === "replaced" || i.status === "cancelled" || i.classSessionId === session.id) continue;
    const verdict = teacherConflict(session, i, bufferMinutes);
    if (verdict) out.push({ otherBranch: i.branchId !== session.branchId, travel: verdict.travel });
  }
  return out;
}

/** Suggested: no clash, available (or not recorded), not another level, and assignable. */
export function isSuggested(c: Omit<SubstituteCandidate, "suggested">): boolean {
  return c.clashes.length === 0 && (c.availability === "available" || c.availability === "not_recorded") && c.levelMatch !== "mismatch" && c.canAssign;
}

const AVAILABILITY_RANK: Record<CandidateAvailability, number> = { available: 0, not_recorded: 1, outside_hours: 2, day_off: 3 };
const LEVEL_RANK: Record<LevelMatch, number> = { match: 0, any_level: 1, no_course_level: 1, mismatch: 2 };
/** Home at the session's branch, then teaching there from elsewhere, then needing the branch added. */
const placeRank = (c: SubstituteCandidate) => (c.atBranch ? (c.otherBranch ? 1 : 0) : 2);

function compare(a: SubstituteCandidate, b: SubstituteCandidate): number {
  return (
    placeRank(a) - placeRank(b) ||
    LEVEL_RANK[a.levelMatch] - LEVEL_RANK[b.levelMatch] ||
    AVAILABILITY_RANK[a.availability] - AVAILABILITY_RANK[b.availability] ||
    a.clashes.length - b.clashes.length ||
    a.fullName.localeCompare(b.fullName, "vi") ||
    a.teacherId.localeCompare(b.teacherId)
  );
}

/** Suggested first, then the rest; each group ranked by `compare`. */
export function rankCandidates(cs: readonly SubstituteCandidate[]): { suggested: SubstituteCandidate[]; others: SubstituteCandidate[] } {
  return {
    suggested: cs.filter((c) => c.suggested).sort(compare),
    others: cs.filter((c) => !c.suggested).sort(compare),
  };
}

/**
 * The "when" rule (defaults row 251): the session is scheduled or moved, has not ended, has no
 * attendance mark or lesson report, and the class is not finished or cancelled.
 */
export function substituteEditable(s: { status: string; endsAt: Date; hasRecords: boolean; classStatus: string }, now: Date): boolean {
  return (s.status === "scheduled" || s.status === "moved") && now.getTime() < s.endsAt.getTime() && !s.hasRecords && (s.classStatus === "planned" || s.classStatus === "open");
}
