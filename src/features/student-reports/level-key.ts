// The level of a course as a grouping key (issue #505, defaults row 452). `course.level` is free text, so "A1" and " a1 " are one
// level (`normalizeLevel`); a course without a level has the reserved key below. Pure; shared by the owner's course and level
// comparison and by the student list it opens.
import { normalizeLevel } from "@/features/placement-tests/level";

/** The key of "no level set" (never produced by a level text, which is lower-cased and has no leading underscores pair). */
export const NO_LEVEL_KEY = "__none__";

export function levelKeyOf(level: string | null | undefined): string {
  const n = normalizeLevel(level);
  return n === "" ? NO_LEVEL_KEY : n;
}
