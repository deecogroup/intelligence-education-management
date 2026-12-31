// Lesson report form (issue #92): input schema, the stored JSON shapes and the pure rules the
// service and the screen share. Report contents stay generic while defaults row 50 is open:
// topic, what was covered (vocabulary, grammar, skills, as in the syllabus lesson), materials
// (links), the teacher's note, and for a partly covered lesson the parts not covered.
//
// Stored (0022 columns):
// - covered_content: { vocabulary?, grammar?, skills? }: the texts of the parts covered.
// - carry_over (only when coverage = 'partial'): { vocabulary?, grammar?, skills?, note? }: the
//   texts of the parts not covered, and an optional note on what is left. The next session's
//   pre-fill (app_lesson_report_prefill) starts from them (AC3).
// The form edits every part's text and ticks which parts were not covered; saving moves the
// ticked parts' texts from covered_content to carry_over.
import { z } from "zod";
import { LESSON_COVERAGES, type LessonCoverage } from "@/db/schema";
import type { LessonReportAuditField } from "@/lib/audit/actions";
import { CORRECTION_REASONS } from "@/features/attendance/sheet";
import {
  linkUrl,
  MAX_EXERCISES,
  MAX_LINKS,
  notes,
  oneLine,
  readExercises,
  readMaterials,
  type Material,
} from "@/features/syllabus/schema";

export const CONTENT_PARTS = ["vocabulary", "grammar", "skills"] as const;
export type ContentPart = (typeof CONTENT_PARTS)[number];
export type ContentTexts = Record<ContentPart, string | null>;

export const MAX_TOPIC = 200;
export const MAX_LESSON_REPORT_TEXT = 2000;
export const MAX_CARRY_OVER_NOTE = 500;
export const MAX_REPORT_MATERIALS = MAX_LINKS;

const material = z.strictObject({ label: oneLine(120), url: linkUrl });

export const MAX_REPORT_EXERCISES = MAX_EXERCISES;
export const MAX_EXERCISE_INSTRUCTIONS = 500;

/** A real calendar day as `yyyy-mm-dd`. */
const isoDay = z.iso.date("validation.invalid");

/** An exercise as the form sends it: the ticked ones only, in order (#93). */
export const exerciseInputSchema = z.strictObject({
  /** The stored exercise's id; null for a new one (planned or added). */
  id: z.uuid().nullable(),
  title: oneLine(200).pipe(z.string().min(1, "validation.required")),
  instructions: oneLine(MAX_EXERCISE_INSTRUCTIONS).transform((s) =>
    s === "" ? null : s,
  ),
  link: z
    .string()
    .trim()
    .transform((s) => (s === "" ? null : s))
    // The database's rule too (exercise_link_check): no whitespace anywhere.
    .pipe(
      linkUrl.regex(/^https?:\/\/\S+$/, "syllabus.invalid_link").nullable(),
    ),
  dueDate: isoDay,
});
export type ExerciseInput = z.output<typeof exerciseInputSchema>;

export const saveLessonReportSchema = z.strictObject({
  sessionId: z.uuid(),
  /** The lesson the form showed (null without one): a new report refuses a changed link (stale). */
  syllabusLessonId: z.uuid().nullable(),
  /** The stored report's version as loaded; null for a new report. */
  version: z.number().int().positive().nullable(),
  coverage: z.enum(LESSON_COVERAGES),
  topic: oneLine(MAX_TOPIC).pipe(z.string().min(1, "validation.required")),
  content: z.strictObject({ vocabulary: notes, grammar: notes, skills: notes }),
  /** Parts not covered (partial only; ignored when full). */
  notCovered: z.array(z.enum(CONTENT_PARTS)).max(CONTENT_PARTS.length),
  carryOverNote: notes.pipe(
    z.string().max(MAX_CARRY_OVER_NOTE, "validation.too_long").nullable(),
  ),
  materials: z.array(material).max(MAX_REPORT_MATERIALS, "validation.too_long"),
  teacherNote: notes,
  /**
   * A draft was accepted in this form and the note has not been empty since (#699, ADR 0031 §9). The server decides
   * what is stored: see `markFor` in the service.
   */
  aiAssisted: z.boolean().default(false),
  /** The exercises to keep, ticked ones only (#93): an unticked stored exercise is removed. */
  exercises: z
    .array(exerciseInputSchema)
    .max(MAX_REPORT_EXERCISES, "validation.too_long"),
  reasonCode: z.enum(CORRECTION_REASONS).nullish(),
});
export type SaveLessonReportInput = z.input<typeof saveLessonReportSchema>;
export type ParsedLessonReport = z.output<typeof saveLessonReportSchema>;

/** An exercise row on the form: stored ones ticked, planned ones ticked on a new report. */
export type ExerciseDraft = {
  id: string | null;
  title: string;
  instructions: string | null;
  link: string | null;
  /** `yyyy-mm-dd`; null when no default is known (no later session). */
  dueDate: string | null;
  ticked: boolean;
};

export type StoredExercise = {
  id: string;
  title: string;
  instructions: string | null;
  link: string | null;
  dueDate: string;
};

/**
 * The exercise rows of the form (#93 AC1): a new report lists the lesson's planned exercises
 * ticked with the default due date; a saved report lists its stored exercises ticked, then the
 * lesson's planned exercises it does not hold (by title) unticked.
 */
export function exerciseDrafts(
  stored: StoredExercise[] | null,
  planned: unknown,
  defaultDue: string | null,
): ExerciseDraft[] {
  const plan = readExercises(planned);
  if (stored === null)
    return plan.map((e) => ({
      id: null,
      title: e.title,
      instructions: e.instructions,
      link: null,
      dueDate: defaultDue,
      ticked: true,
    }));
  const titles = new Set(stored.map((e) => e.title));
  return [
    ...stored.map((e) => ({ ...e, ticked: true })),
    ...plan
      .filter((e) => !titles.has(e.title))
      .map((e) => ({
        id: null,
        title: e.title,
        instructions: e.instructions,
        link: null,
        dueDate: defaultDue,
        ticked: false,
      })),
  ];
}

export type ExercisePlan = {
  inserts: (ExerciseInput & { sortOrder: number })[];
  updates: (ExerciseInput & { id: string; sortOrder: number })[];
  deletes: string[];
  /** An id the form sent that is not stored (removed meanwhile). */
  unknownIds: boolean;
};

/** What saving `next` over `stored` (in sort order) writes. Equal rows are left alone. */
export function planExercises(
  stored: (StoredExercise & { sortOrder: number })[],
  next: ExerciseInput[],
): ExercisePlan {
  const byId = new Map(stored.map((e) => [e.id, e]));
  const kept = new Set<string>();
  const plan: ExercisePlan = {
    inserts: [],
    updates: [],
    deletes: [],
    unknownIds: false,
  };
  next.forEach((e, i) => {
    const sortOrder = i + 1;
    const id = e.id?.toLowerCase() ?? null;
    if (id === null) return plan.inserts.push({ ...e, sortOrder });
    const before = byId.get(id);
    if (!before || kept.has(id)) {
      plan.unknownIds = true;
      return;
    }
    kept.add(id);
    if (
      before.sortOrder !== sortOrder ||
      before.title !== e.title ||
      before.instructions !== e.instructions ||
      before.link !== e.link ||
      before.dueDate !== e.dueDate
    ) {
      plan.updates.push({ ...e, id, sortOrder });
    }
  });
  plan.deletes = stored.filter((e) => !kept.has(e.id)).map((e) => e.id);
  return plan;
}

export const exercisesChanged = (p: ExercisePlan) =>
  p.inserts.length + p.updates.length + p.deletes.length > 0;

/** Index of the first exercise due before the session's local day, or -1 (#93 AC3). */
export const firstDueBefore = (
  exercises: { dueDate: string | null }[],
  sessionDay: string,
) => exercises.findIndex((e) => e.dueDate !== null && e.dueDate < sessionDay);

/** What the form edits. */
export type LessonReportForm = {
  coverage: LessonCoverage;
  topic: string;
  content: ContentTexts;
  notCovered: ContentPart[];
  carryOverNote: string | null;
  materials: Material[];
  teacherNote: string | null;
  /** The form's own copy of the stored mark (#699): true after a draft is accepted. */
  aiAssisted: boolean;
};

/** The columns a save writes (besides the lesson, which the service decides). */
export type StoredReport = {
  coverage: LessonCoverage;
  topic: string;
  coveredContent: Partial<Record<ContentPart, string>>;
  carryOver: (Partial<Record<ContentPart, string>> & { note?: string }) | null;
  materials: Material[];
  teacherNote: string | null;
  /** AI helped write the note (#699, migration 0195). */
  aiAssisted: boolean;
};

export type CarryOver = {
  parts: Partial<Record<ContentPart, string>>;
  note: string | null;
};

const text = z.string().max(MAX_LESSON_REPORT_TEXT * 2);
const storedParts = z.object({
  vocabulary: text.nullish(),
  grammar: text.nullish(),
  skills: text.nullish(),
  note: text.nullish(),
});

function parts(v: unknown): Partial<Record<ContentPart, string>> {
  const r = storedParts.safeParse(v);
  if (!r.success) return {};
  const out: Partial<Record<ContentPart, string>> = {};
  for (const p of CONTENT_PARTS) if (r.data[p]) out[p] = r.data[p]!;
  return out;
}

/** A stored carry_over object read back leniently; null when it holds nothing. */
export function readCarryOver(v: unknown): CarryOver | null {
  if (v === null || v === undefined) return null;
  const r = storedParts.safeParse(v);
  if (!r.success) return null;
  const p = parts(v);
  const note = r.data.note || null;
  return Object.keys(p).length === 0 && !note ? null : { parts: p, note };
}

/** The form's values as stored: parts not covered move to carry_over (partial only). */
export function toStored(
  input: Pick<
    ParsedLessonReport,
    | "coverage"
    | "topic"
    | "content"
    | "notCovered"
    | "carryOverNote"
    | "materials"
    | "teacherNote"
    | "aiAssisted"
  >,
): StoredReport {
  const notCovered = new Set(
    input.coverage === "partial" ? input.notCovered : [],
  );
  const coveredContent: StoredReport["coveredContent"] = {};
  const carry: NonNullable<StoredReport["carryOver"]> = {};
  for (const p of CONTENT_PARTS) {
    const v = input.content[p];
    if (!v) continue;
    if (notCovered.has(p)) carry[p] = v;
    else coveredContent[p] = v;
  }
  if (input.coverage === "partial" && input.carryOverNote)
    carry.note = input.carryOverNote;
  return {
    coverage: input.coverage,
    topic: input.topic,
    coveredContent,
    carryOver: input.coverage === "partial" ? carry : null,
    materials: input.materials,
    teacherNote: input.teacherNote,
    aiAssisted: input.aiAssisted,
  };
}

/** A partly covered lesson must say what is left: a part with text, or a note (AC3). */
export function carryOverMissing(s: StoredReport): boolean {
  return (
    s.coverage === "partial" &&
    (s.carryOver === null || Object.keys(s.carryOver).length === 0)
  );
}

/** A stored report as the form shows it (the inverse of toStored). */
export function fromStored(row: {
  coverage: LessonCoverage;
  topic: string;
  coveredContent: unknown;
  carryOver: unknown;
  materials: unknown;
  teacherNote: string | null;
  aiAssisted: boolean;
}): LessonReportForm {
  const covered = parts(row.coveredContent);
  const carry =
    row.coverage === "partial" ? readCarryOver(row.carryOver) : null;
  const content = {} as ContentTexts;
  for (const p of CONTENT_PARTS)
    content[p] = carry?.parts[p] ?? covered[p] ?? null;
  return {
    coverage: row.coverage,
    topic: row.topic,
    content,
    notCovered: CONTENT_PARTS.filter((p) => carry?.parts[p] !== undefined),
    carryOverNote: carry?.note ?? null,
    materials: readMaterials(row.materials),
    teacherNote: row.teacherNote,
    aiAssisted: row.aiAssisted,
  };
}

export type PrefillLesson = {
  id: string;
  title: string;
  vocabulary: string | null;
  grammar: string | null;
  skills: string | null;
  materials: unknown;
};

/**
 * A new report's starting values (AC1, AC3, AC5): the session's lesson (empty without one), and
 * when the previous session left part of this same lesson (the 0026 rule repeats it), only the
 * parts left. Topic: the lesson's title (AC5: empty without a lesson, then required).
 */
export function prefillForm(
  lesson: PrefillLesson | null,
  carry: { lessonId: string | null; value: CarryOver } | null,
): LessonReportForm {
  const content: ContentTexts = {
    vocabulary: lesson?.vocabulary ?? null,
    grammar: lesson?.grammar ?? null,
    skills: lesson?.skills ?? null,
  };
  if (
    lesson &&
    carry &&
    carry.lessonId === lesson.id &&
    Object.keys(carry.value.parts).length > 0
  ) {
    for (const p of CONTENT_PARTS) content[p] = carry.value.parts[p] ?? null;
  }
  return {
    coverage: "full",
    topic: lesson?.title.slice(0, MAX_TOPIC) ?? "",
    content,
    notCovered: [],
    carryOverNote: null,
    materials: lesson ? readMaterials(lesson.materials) : [],
    teacherNote: null,
    aiAssisted: false,
  };
}

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Fields a save changes (names only, LESSON_REPORT_AUDIT_FIELDS). For a new report: every field
 * it fills (coverage and topic always).
 */
export function changedFields(
  before: (StoredReport & { syllabusLessonId: string | null }) | null,
  after: StoredReport & { syllabusLessonId: string | null },
): LessonReportAuditField[] {
  if (!before) {
    const out: LessonReportAuditField[] = [];
    if (after.syllabusLessonId) out.push("syllabusLessonId");
    out.push("coverage", "topic");
    if (Object.keys(after.coveredContent).length > 0)
      out.push("coveredContent");
    if (after.carryOver && Object.keys(after.carryOver).length > 0)
      out.push("carryOver");
    if (after.materials.length > 0) out.push("materials");
    if (after.teacherNote) out.push("teacherNote");
    if (after.aiAssisted) out.push("aiAssisted");
    return out;
  }
  const out: LessonReportAuditField[] = [];
  if (before.syllabusLessonId !== after.syllabusLessonId)
    out.push("syllabusLessonId");
  if (before.coverage !== after.coverage) out.push("coverage");
  if (before.topic !== after.topic) out.push("topic");
  if (
    !sameJson(sortKeys(before.coveredContent), sortKeys(after.coveredContent))
  )
    out.push("coveredContent");
  if (
    !sameJson(
      before.carryOver && sortKeys(before.carryOver),
      after.carryOver && sortKeys(after.carryOver),
    )
  )
    out.push("carryOver");
  if (!sameJson(before.materials, after.materials)) out.push("materials");
  if ((before.teacherNote ?? null) !== (after.teacherNote ?? null))
    out.push("teacherNote");
  if (before.aiAssisted !== after.aiAssisted) out.push("aiAssisted");
  return out;
}

function sortKeys(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(o).sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** A stored row in the shape changedFields compares (lenient: rows other writers stored). */
export function storedFromRow(row: {
  coverage: LessonCoverage;
  topic: string;
  coveredContent: unknown;
  carryOver: unknown;
  materials: unknown;
  teacherNote: string | null;
  aiAssisted: boolean;
}): StoredReport {
  const carry =
    row.carryOver === null || row.carryOver === undefined
      ? null
      : storedParts.safeParse(row.carryOver);
  return {
    coverage: row.coverage,
    topic: row.topic,
    coveredContent: parts(row.coveredContent),
    carryOver:
      carry === null
        ? null
        : carry.success
          ? {
              ...parts(row.carryOver),
              ...(carry.data.note ? { note: carry.data.note } : {}),
            }
          : // Unreadable stored JSON: compare as changed whatever the form sends.
            ({ note: "\u0000" } as NonNullable<StoredReport["carryOver"]>),
    materials: readMaterials(row.materials),
    teacherNote: row.teacherNote,
    aiAssisted: row.aiAssisted,
  };
}
