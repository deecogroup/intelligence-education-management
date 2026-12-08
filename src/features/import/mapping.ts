import type { ImportKind } from "@/db/schema";
import { fieldsFor, isFieldOf, requiredFor, type ImportFieldKey } from "./fields";
import { normalizeHeader } from "./normalize";

// One entry per source column, in column order. null = the column is ignored.
export type ColumnMapping = (ImportFieldKey | null)[];

/**
 * Suggests a field for each header. Exact matches on a specific synonym win, then
 * headers that contain one as whole words (longer first), then generic synonyms such as
 * "SĐT". Each field and each column is used once.
 */
export function suggestMapping(headers: readonly string[], kind: ImportKind = "students"): ColumnMapping {
  type Candidate = { column: number; field: ImportFieldKey; score: number };
  const candidates: Candidate[] = [];

  headers.forEach((header, column) => {
    const normalized = normalizeHeader(header);
    if (!normalized) return;
    const padded = ` ${normalized} `;
    for (const field of fieldsFor(kind)) {
      const lists = [
        { synonyms: field.synonyms, exact: 3000, contains: 2000 },
        { synonyms: field.fallbackSynonyms ?? [], exact: 1000, contains: 0 },
      ];
      for (const { synonyms, exact, contains } of lists) {
        for (const synonym of synonyms) {
          if (normalized === synonym) {
            candidates.push({ column, field: field.key, score: exact + synonym.length });
          } else if (synonym.length >= 3 && padded.includes(` ${synonym} `)) {
            candidates.push({ column, field: field.key, score: contains + synonym.length });
          }
        }
      }
    }
  });

  candidates.sort((a, b) => b.score - a.score || a.column - b.column);
  const mapping: ColumnMapping = headers.map(() => null);
  const used = new Set<ImportFieldKey>();
  for (const c of candidates) {
    if (mapping[c.column] !== null || used.has(c.field)) continue;
    mapping[c.column] = c.field;
    used.add(c.field);
  }
  return mapping;
}

export type MappingProblem =
  | { code: "missingRequired"; fields: ImportFieldKey[] }
  | { code: "duplicateField"; fields: ImportFieldKey[] }
  /** Enrolments and payments: neither the student code nor both name and parent phone are mapped. */
  | { code: "missingStudentKey" }
  | { code: "columnCount" }
  | { code: "unknownField" };

/** Checks a mapping before it is saved. Returns null when it can be saved. */
export function checkMapping(
  headers: readonly string[],
  mapping: readonly unknown[],
  kind: ImportKind = "students",
): MappingProblem | null {
  if (mapping.length !== headers.length) return { code: "columnCount" };
  if (!mapping.every((m) => m === null || isFieldOf(kind, m))) return { code: "unknownField" };
  const fields = mapping.filter((m): m is ImportFieldKey => m !== null);

  const seen = new Set<ImportFieldKey>();
  const duplicates = new Set<ImportFieldKey>();
  for (const f of fields) (seen.has(f) ? duplicates : seen).add(f);
  if (duplicates.size) return { code: "duplicateField", fields: [...duplicates] };

  const missing = requiredFor(kind).filter((f) => !seen.has(f));
  if (missing.length) return { code: "missingRequired", fields: missing };
  if ((kind === "enrolments" || kind === "payments") && !seen.has("studentCode") && !(seen.has("studentFullName") && seen.has("parentPhone"))) {
    return { code: "missingStudentKey" };
  }
  return null;
}

/**
 * Identifies a header row so that a saved mapping can be offered for a later file with
 * the same headers. Accents, case and spacing do not matter; column order does.
 */
export function headerSignature(headers: readonly string[]): string {
  return headers.map(normalizeHeader).join("|");
}
