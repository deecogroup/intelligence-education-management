// The level a placement test suggests when enrolling (issue #165 AC2, defaults row 359). Pure
// functions, shared by the enrol screen and its tests. `student.level` is never written from here.
type EnrolCourseLevel = { id: string; level: string | null };

/** NFC, trimmed, case-insensitive form of a level label ("  A1 " and "a1" are the same level). */
export function normalizeLevel(value: string | null | undefined): string {
  return (value ?? "").normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("vi");
}

export function levelMatches(courseLevel: string | null | undefined, suggested: string | null | undefined): boolean {
  const a = normalizeLevel(courseLevel);
  return a !== "" && a === normalizeLevel(suggested);
}

/**
 * Courses with the suggested level first (their order is kept), then the others in their order.
 * `preselectId` is set only when exactly one course matches; staff may still choose any course.
 */
export function orderByPlacementLevel<T extends EnrolCourseLevel>(courses: readonly T[], suggested: string | null | undefined): { courses: T[]; matchingIds: Set<string>; preselectId: string | null } {
  const matching = courses.filter((c) => levelMatches(c.level, suggested));
  const rest = courses.filter((c) => !levelMatches(c.level, suggested));
  return { courses: [...matching, ...rest], matchingIds: new Set(matching.map((c) => c.id)), preselectId: matching.length === 1 ? matching[0].id : null };
}
