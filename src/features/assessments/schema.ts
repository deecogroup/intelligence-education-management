// Class test sheets and scores (issue #173): input schemas and the pure checks of one save.
// Numbers stay text here and are read with ./score (no floating point). Errors are codes of
// src/lib/errors.ts, shown from messages/vi.json.
import { z } from "zod";
import { CLASS_ASSESSMENT_KINDS } from "@/db/schema";
import { optionalDate } from "@/features/students/schemas";
import type { ErrorCode } from "@/lib/errors";
import { checkMaxScore, checkScore } from "./score";

export const MAX_SCALE_LENGTH = 50;
export const MAX_LEVEL_LENGTH = 50;
export const MAX_COMMENT_LENGTH = 2000;
/** Students per save (a class is far smaller; the cap keeps one request bounded). */
export const MAX_RESULT_ROWS = 200;

const text = (max: number) => z.string().max(max * 4);

/** Trimmed, single-spaced text; empty stays "". */
export function cleanText(value: string): string {
  return value.normalize("NFC").trim().replace(/[ \t]+/g, " ");
}

const sheetFields = {
  kind: z.enum(CLASS_ASSESSMENT_KINDS, "validation.required"),
  assessedOn: optionalDate.pipe(z.string("validation.required")),
  maxScore: z.string().max(20),
  scale: text(MAX_SCALE_LENGTH),
};

export const createSheetSchema = z.strictObject({ classId: z.uuid(), ...sheetFields });
export const updateSheetSchema = z.strictObject({ id: z.uuid(), version: z.number().int().min(1), ...sheetFields });
export const deleteSheetSchema = z.strictObject({ id: z.uuid() });

export const saveResultsSchema = z.strictObject({
  sheetId: z.uuid(),
  rows: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        /** The stored result the screen showed (null: none yet) and its version. */
        assessmentId: z.uuid().nullable(),
        version: z.number().int().min(1).nullable(),
        score: z.string().max(20),
        level: text(MAX_LEVEL_LENGTH),
        comment: text(MAX_COMMENT_LENGTH),
      }),
    )
    .max(MAX_RESULT_ROWS),
});

export type SheetFieldsInput = { kind: string; assessedOn: string; maxScore: string; scale: string };

export type CheckedSheetFields = {
  kind: (typeof CLASS_ASSESSMENT_KINDS)[number];
  assessedOn: string;
  /** Canonical decimal text ("10.00"). */
  maxScore: string;
  scale: string;
};

/** Field errors of a sheet's fields (kind and date are checked by the zod schema). */
export function checkSheetFields(v: { kind: CheckedSheetFields["kind"]; assessedOn: string; maxScore: string; scale: string }): { ok: true; value: CheckedSheetFields } | { ok: false; fields: Record<string, ErrorCode> } {
  const fields: Record<string, ErrorCode> = {};
  const max = checkMaxScore(v.maxScore);
  if (!max.ok) fields.maxScore = v.maxScore.trim() === "" ? "validation.required" : "assessments.max_invalid";
  const scale = cleanText(v.scale);
  if (scale === "") fields.scale = "validation.required";
  else if ([...scale].length > MAX_SCALE_LENGTH) fields.scale = "validation.too_long";
  if (Object.keys(fields).length > 0 || !max.ok) return { ok: false, fields };
  return { ok: true, value: { kind: v.kind, assessedOn: v.assessedOn, maxScore: max.value, scale } };
}

export type ResultInput = z.output<typeof saveResultsSchema>["rows"][number];

export type CheckedResult = {
  studentId: string;
  assessmentId: string | null;
  version: number | null;
  /** Canonical decimal text, or null. */
  score: string | null;
  level: string | null;
  comment: string | null;
};

/**
 * One row of the score sheet, checked against the sheet's maximum. Field errors are keyed
 * `<studentId>.score`, `<studentId>.level` and `<studentId>.comment`.
 */
export function checkResultRow(row: ResultInput, maxScore: string): { ok: true; value: CheckedResult } | { ok: false; fields: Record<string, ErrorCode> } {
  const fields: Record<string, ErrorCode> = {};
  const score = checkScore(row.score, maxScore);
  if (!score.ok) fields[`${row.studentId}.score`] = score.reason === "above" ? "assessments.score_above_max" : "assessments.score_invalid";
  const level = cleanText(row.level);
  if ([...level].length > MAX_LEVEL_LENGTH) fields[`${row.studentId}.level`] = "validation.too_long";
  const comment = row.comment.normalize("NFC").trim();
  if ([...comment].length > MAX_COMMENT_LENGTH) fields[`${row.studentId}.comment`] = "validation.too_long";
  if (Object.keys(fields).length > 0 || !score.ok) return { ok: false, fields };
  return {
    ok: true,
    value: {
      studentId: row.studentId,
      assessmentId: row.assessmentId,
      version: row.version,
      score: score.value,
      level: level === "" ? null : level,
      comment: comment === "" ? null : comment,
    },
  };
}

export type StoredResult = { assessmentId: string; version: number; score: string | null; level: string | null; comment: string | null };

export type ResultPlan = {
  inserts: CheckedResult[];
  updates: (CheckedResult & { assessmentId: string; version: number })[];
  deletes: { assessmentId: string; version: number; studentId: string }[];
  /** Rows that differ from what the screen showed (the screen is out of date). */
  stale: string[];
};

const isEmpty = (r: CheckedResult) => r.score === null && r.level === null && r.comment === null;

/**
 * What a save does: new rows are inserted, changed ones updated, cleared ones deleted, equal ones
 * skipped (a repeated save writes nothing). A row whose screen version is not the stored one is
 * stale and nothing is saved.
 */
export function planResults(rows: CheckedResult[], stored: ReadonlyMap<string, StoredResult>): ResultPlan {
  const plan: ResultPlan = { inserts: [], updates: [], deletes: [], stale: [] };
  for (const r of rows) {
    const s = stored.get(r.studentId);
    if (!s) {
      // The screen showed a result that is gone now.
      if (r.assessmentId !== null) plan.stale.push(r.studentId);
      else if (!isEmpty(r)) plan.inserts.push(r);
      continue;
    }
    if (r.assessmentId !== s.assessmentId || r.version !== s.version) {
      // Same content: nothing to do whatever the version. Else the screen is out of date.
      if (r.score === s.score && r.level === s.level && r.comment === s.comment) continue;
      plan.stale.push(r.studentId);
      continue;
    }
    if (isEmpty(r)) plan.deletes.push({ assessmentId: s.assessmentId, version: s.version, studentId: r.studentId });
    else if (r.score !== s.score || r.level !== s.level || r.comment !== s.comment) plan.updates.push({ ...r, assessmentId: s.assessmentId, version: s.version });
  }
  return plan;
}
