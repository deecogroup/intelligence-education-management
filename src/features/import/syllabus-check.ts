// Syllabus import (issue #91): reading and checking the rows of a job of kind "syllabus". One
// row per lesson of the job's course. Pure functions: the service adds what the database knows
// (the course's lessons now) to the summary.
//
// GUESS (defaults rows 49 and 90; no sample files yet): materials are one link per line, with
// an optional name before it ("Sách bài 1 https://…"); homework is one exercise per line.
import { readExercises, readMaterials, type Material, type PlannedExercise } from "@/features/syllabus/schema";
import type { CheckedRow, CheckSummary, Problem, ProblemCode, ProblemLevel, RowData, SyllabusSummary } from "./check";
import type { ImportFieldKey } from "./fields";
import { isCustomTarget, type ColumnMapping } from "./mapping";
import type { SheetRow } from "./parse";

const LIMITS: Partial<Record<ImportFieldKey, number>> = {
  lessonTitle: 200,
  lessonVocabulary: 2000,
  lessonGrammar: 2000,
  lessonSkills: 2000,
  lessonMaterials: 10_000,
  lessonExercises: 10_000,
};

const oneLine = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
const multiLine = (s: string) =>
  s
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Most materials and exercises kept per lesson (the editor's limits). */
const MAX_ITEMS = 20;

/**
 * Material links of a cell: one per line, http(s) only; other lines are dropped (`ignored`), and
 * links past the first MAX_ITEMS too (`over`).
 */
export function parseMaterials(cell: string | undefined): { materials: Material[]; ignored: number; over: number } {
  if (!cell) return { materials: [], ignored: 0, over: 0 };
  const lines = multiLine(cell)
    .split("\n")
    .filter((l) => l !== "");
  const materials: Material[] = [];
  let ignored = 0;
  for (const line of lines) {
    const m = /https?:\/\/\S+/i.exec(line);
    const label = m ? oneLine(line.slice(0, m.index).replace(/[:\-|–—]+\s*$/, "")).slice(0, 120) : "";
    const parsed = m ? readMaterials([{ label, url: m[0] }]) : [];
    if (parsed.length) materials.push(parsed[0]);
    else ignored++;
  }
  return { materials: materials.slice(0, MAX_ITEMS), ignored, over: Math.max(0, materials.length - MAX_ITEMS) };
}

const exerciseLines = (cell: string) =>
  multiLine(cell)
    .split("\n")
    .filter((l) => l !== "");

/** Planned homework of a cell: one exercise per line (title up to 200 characters, longer is an error at check). */
export function parseExercises(cell: string | undefined): PlannedExercise[] {
  if (!cell) return [];
  return readExercises(
    exerciseLines(cell)
      .slice(0, MAX_ITEMS)
      .map((title) => ({ title: title.slice(0, 200), instructions: null })),
  );
}

/** A lesson as the commit writes it, from a stored row's data. */
export type ImportedLesson = {
  title: string;
  vocabulary: string | null;
  grammar: string | null;
  skills: string | null;
  materials: Material[];
  plannedExercises: PlannedExercise[];
};

export function lessonFromData(data: RowData): ImportedLesson {
  return {
    title: data.lessonTitle ?? "",
    vocabulary: data.lessonVocabulary ?? null,
    grammar: data.lessonGrammar ?? null,
    skills: data.lessonSkills ?? null,
    materials: parseMaterials(data.lessonMaterials).materials,
    plannedExercises: parseExercises(data.lessonExercises),
  };
}

/** Values and value problems of one row. */
export function syllabusValues(row: SheetRow, mapping: ColumnMapping): { data: RowData; problems: Problem[] } {
  const raw: Partial<Record<ImportFieldKey, string>> = {};
  mapping.forEach((field, i) => {
    const v = row.cells[i]?.trim();
    if (field && !isCustomTarget(field) && v) raw[field] = v;
  });
  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey, code: ProblemCode, level: ProblemLevel) => problems.push({ field, code, level });

  if (raw.lessonNumber) {
    const n = raw.lessonNumber.replace(/^(bài|bai|lesson|unit|buổi|buoi)\s*/i, "").trim();
    if (/^\d{1,4}$/.test(n) && Number(n) >= 1) data.lessonNumber = String(Number(n));
    else problem("lessonNumber", "invalidLessonNumber", "error");
  }
  if (raw.lessonTitle) data.lessonTitle = oneLine(raw.lessonTitle);
  if (!data.lessonTitle) problem("lessonTitle", "required", "error");
  for (const key of ["lessonVocabulary", "lessonGrammar", "lessonSkills", "lessonMaterials", "lessonExercises"] as const) {
    if (raw[key]) data[key] = multiLine(raw[key]);
  }
  for (const [key, max] of Object.entries(LIMITS) as [ImportFieldKey, number][]) {
    if ((data[key]?.length ?? 0) > max) problem(key, "tooLong", "error");
  }
  const materials = parseMaterials(data.lessonMaterials);
  if (materials.ignored > 0) problem("lessonMaterials", "linkIgnored", "warning");
  if (materials.over > 0) problem("lessonMaterials", "tooManyItems", "warning");
  if (data.lessonExercises) {
    const lines = exerciseLines(data.lessonExercises);
    if (lines.some((l) => l.length > 200)) problem("lessonExercises", "tooLong", "error");
    if (lines.length > MAX_ITEMS) problem("lessonExercises", "tooManyItems", "warning");
  }
  return { data, problems };
}

/**
 * Checks every row (AC2): rows without a lesson number are numbered in file order; when some
 * rows have a number, every row needs one, and a number used twice is an error on both rows.
 */
export function checkSyllabusRows(rows: readonly SheetRow[], mapping: ColumnMapping): CheckedRow[] {
  const values = rows.map((r) => ({ rowNumber: r.rowNumber, ...syllabusValues(r, mapping) }));
  const numbered = values.some((v) => v.data.lessonNumber !== undefined || v.problems.some((p) => p.code === "invalidLessonNumber"));
  const byNumber = new Map<string, number[]>();
  for (const v of values) {
    if (v.data.lessonNumber) byNumber.set(v.data.lessonNumber, [...(byNumber.get(v.data.lessonNumber) ?? []), v.rowNumber]);
  }
  return values.map((v) => {
    const problems = [...v.problems];
    if (numbered && v.data.lessonNumber === undefined && !problems.some((p) => p.code === "invalidLessonNumber")) {
      problems.push({ field: "lessonNumber", code: "lessonNumberMissing", level: "error" });
    }
    const same = v.data.lessonNumber ? byNumber.get(v.data.lessonNumber)! : [];
    if (same.length > 1) {
      const other = same.find((n) => n !== v.rowNumber)!;
      problems.push({ field: "lessonNumber", code: "lessonNumberRepeated", level: "error", otherRow: other });
    }
    const result = problems.some((p) => p.level === "error") ? "error" : problems.some((p) => p.level === "warning") ? "warning" : "ready";
    return {
      rowNumber: v.rowNumber,
      data: v.data,
      result,
      problems,
      actions: result === "error" ? ["skip"] : ["create", "skip"],
      action: result === "error" ? null : "create",
      fillStudentId: null,
    } satisfies CheckedRow;
  });
}

/** The rows the commit creates, in lesson order: by lesson number when the file has them, else file order. */
export function lessonOrder<T extends { rowNumber: number; data: RowData }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const na = a.data.lessonNumber ? Number(a.data.lessonNumber) : null;
    const nb = b.data.lessonNumber ? Number(b.data.lessonNumber) : null;
    if (na !== null && nb !== null && na !== nb) return na - nb;
    return a.rowNumber - b.rowNumber;
  });
}

export function summarizeSyllabus(
  rows: readonly Pick<CheckedRow, "result" | "problems" | "action">[],
  course: Omit<SyllabusSummary, "lessonsToCreate">,
): CheckSummary {
  const s: CheckSummary = {
    total: rows.length,
    ready: 0,
    warning: 0,
    error: 0,
    duplicate: 0,
    studentsToCreate: 0,
    studentsToFill: 0,
    guardiansToCreate: 0,
    siblingsLinked: 0,
    skipped: 0,
    blocking: 0,
    crossBranchMatches: 0,
  };
  let lessonsToCreate = 0;
  for (const r of rows) {
    s[r.result]++;
    if (r.problems.some((p) => p.code === "lessonNumberRepeated")) s.duplicate++;
    if (r.action === "skip") s.skipped++;
    else if (r.action === null) s.blocking++;
    else lessonsToCreate++;
  }
  return { ...s, syllabus: { lessonsToCreate, ...course } };
}
