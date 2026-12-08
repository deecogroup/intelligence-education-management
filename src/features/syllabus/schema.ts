// Course syllabus editor (issue #90; defaults rows 30 and 49): input schema. The whole syllabus
// is saved at once; the order of `lessons` is the lesson order (lesson n = sequence_no n).
import { z } from "zod";

/** Most lessons one syllabus holds (a long course has about 100 sessions). */
export const MAX_LESSONS = 300;
export const MAX_LINKS = 20;
export const MAX_EXERCISES = 20;

export const oneLine = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().max(max, "validation.too_long"));

/** Multi-line text (one item per line is common); empty = none. */
export const notes = z
  .string()
  .transform((s) =>
    s
      .normalize("NFC")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  )
  .pipe(z.string().max(2000, "validation.too_long"))
  .transform((s) => (s === "" ? null : s));

/** Materials are links only, http(s) (renderers must not trust them, 0022). */
export const linkUrl = z
  .string()
  .trim()
  .max(500, "validation.too_long")
  .refine((s) => {
    try {
      const u = new URL(s);
      return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
    } catch {
      return false;
    }
  }, "syllabus.invalid_link");

export const materialSchema = z.strictObject({ label: oneLine(120), url: linkUrl });
export const plannedExerciseSchema = z.strictObject({
  title: oneLine(200).pipe(z.string().min(1, "validation.required")),
  instructions: oneLine(500).transform((s) => (s === "" ? null : s)),
});

export const lessonSchema = z.strictObject({
  /** Absent for a new lesson. */
  id: z.uuid().optional(),
  title: oneLine(200).pipe(z.string().min(1, "validation.required")),
  vocabulary: notes,
  grammar: notes,
  skills: notes,
  materials: z.array(materialSchema).max(MAX_LINKS, "validation.too_long"),
  plannedExercises: z.array(plannedExerciseSchema).max(MAX_EXERCISES, "validation.too_long"),
});

export const saveSyllabusSchema = z
  .strictObject({
    courseId: z.uuid(),
    /** The syllabus version as loaded; 0 when the course had no syllabus yet. */
    version: z.number().int().min(0),
    lessons: z.array(lessonSchema).max(MAX_LESSONS, "syllabus.too_many_lessons"),
  })
  .refine((v) => {
    const ids = v.lessons.flatMap((l) => (l.id ? [l.id] : []));
    return new Set(ids).size === ids.length;
  }, "validation.invalid");

export type SaveSyllabusInput = z.input<typeof saveSyllabusSchema>;
export type LessonInput = z.output<typeof lessonSchema>;
export type Material = z.output<typeof materialSchema>;
export type PlannedExercise = z.output<typeof plannedExerciseSchema>;

/** Stored JSON read back leniently: rows another writer stored are shown as far as they fit. */
const storedMaterial = z.object({ label: z.string().nullish(), url: z.string() });
const storedExercise = z.object({ title: z.string(), instructions: z.string().nullish() });

export function readMaterials(v: unknown): Material[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((m) => {
    const r = storedMaterial.safeParse(m);
    // Only http(s) links reach the screen, whoever stored them.
    return r.success && linkUrl.safeParse(r.data.url).success ? [{ label: r.data.label ?? "", url: r.data.url }] : [];
  });
}
export function readExercises(v: unknown): PlannedExercise[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((m) => {
    const r = storedExercise.safeParse(m);
    return r.success ? [{ title: r.data.title, instructions: r.data.instructions || null }] : [];
  });
}
