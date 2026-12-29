import type { ImportKind } from "@/db/schema";
import { fieldsFor, isFieldOf, requiredFor, type ImportFieldKey } from "./fields";
import { foldLabel } from "@/features/student-fields/values";
import type { StudentFormField } from "@/features/student-fields/types";
import { normalizeHeader } from "./normalize";

/** A column mapped to one of the center's own student fields (#172): `custom:<key>`, the key of the definition. */
export type CustomTarget = `custom:${string}`;
export const CUSTOM_TARGET_PREFIX = "custom:";
export const customTarget = (key: string): CustomTarget => `${CUSTOM_TARGET_PREFIX}${key}`;
export const isCustomTarget = (value: unknown): value is CustomTarget => typeof value === "string" && value.startsWith(CUSTOM_TARGET_PREFIX) && value.length > CUSTOM_TARGET_PREFIX.length;
export const customKeyOf = (target: CustomTarget): string => target.slice(CUSTOM_TARGET_PREFIX.length);

// One entry per source column, in column order. null = the column is ignored. A `custom:` target is only valid in a
// students file, while the center has that field in use (#172).
export type ColumnMapping = (ImportFieldKey | CustomTarget | null)[];

/**
 * Suggests a field for each header. Exact matches on a specific synonym win, then
 * headers that contain one as whole words (longer first), then generic synonyms such as
 * "SĐT". Each field and each column is used once.
 */
export function suggestMapping(headers: readonly string[], kind: ImportKind = "students", customFields: readonly StudentFormField[] = []): ColumnMapping {
  type Candidate = { column: number; field: ImportFieldKey; score: number };
  const candidates: Candidate[] = [];
  const mapping: ColumnMapping = headers.map(() => null);

  // The center's own fields (#172, students files): a header that is exactly a field's label (accents and case do not
  // matter) is that field, unless the header is also exactly a built-in synonym. "Ca học ở trường" is the center's
  // field, not the school: a built-in synonym merely contained in the header ("trường") must not take it.
  if (kind === "students") {
    const exactBuiltin = new Set(fieldsFor(kind).flatMap((f) => [...f.synonyms, ...(f.fallbackSynonyms ?? [])]));
    const usedCustom = new Set<string>();
    headers.forEach((header, column) => {
      const normalized = normalizeHeader(header);
      if (!normalized || exactBuiltin.has(normalized)) return;
      const hit = customFields.find((f) => !usedCustom.has(f.key) && foldLabel(f.label) === foldLabel(header));
      if (!hit) return;
      usedCustom.add(hit.key);
      mapping[column] = customTarget(hit.key);
    });
  }

  headers.forEach((header, column) => {
    const normalized = normalizeHeader(header);
    if (!normalized || mapping[column] !== null) return;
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
  | { code: "duplicateField"; fields: (ImportFieldKey | CustomTarget)[] }
  /** Enrolments and payments: neither the student code nor both name and parent phone are mapped. */
  | { code: "missingStudentKey" }
  | { code: "columnCount" }
  | { code: "unknownField" };

/** Checks a mapping before it is saved. Returns null when it can be saved. */
export function checkMapping(
  headers: readonly string[],
  mapping: readonly unknown[],
  kind: ImportKind = "students",
  /** The keys of the center's own student fields in use; a `custom:` target is valid only for one of them (#172). */
  customKeys: ReadonlySet<string> = new Set(),
): MappingProblem | null {
  if (mapping.length !== headers.length) return { code: "columnCount" };
  const known = (m: unknown) => (isCustomTarget(m) ? kind === "students" && customKeys.has(customKeyOf(m)) : isFieldOf(kind, m));
  if (!mapping.every((m) => m === null || known(m))) return { code: "unknownField" };
  const fields = mapping.filter((m): m is ImportFieldKey | CustomTarget => m !== null);

  const seen = new Set<ImportFieldKey | CustomTarget>();
  const duplicates = new Set<ImportFieldKey | CustomTarget>();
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
