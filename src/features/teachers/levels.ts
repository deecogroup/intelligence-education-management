// Level tags of a teacher profile (issue #36): free text for now, like course.level, typed in
// the form as one comma-separated text. Pure, shared by the form and its tests.

/** Splits "Starters, B1; B2" into tags; empty parts are dropped (the service also dedupes). */
export function splitLevels(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
