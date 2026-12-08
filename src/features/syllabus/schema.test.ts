import { describe, expect, it } from "vitest";
import { MAX_LESSONS, readExercises, readMaterials, saveSyllabusSchema } from "./schema";

const COURSE = "00000000-0000-4000-8000-000000000001";
const L1 = "00000000-0000-4000-8000-000000000002";
const lesson = (over: Record<string, unknown> = {}) => ({ title: "Bài 1", vocabulary: "", grammar: "", skills: "", materials: [], plannedExercises: [], ...over });
const issues = (v: unknown) => saveSyllabusSchema.safeParse(v).error?.issues.map((i) => [i.path.join("."), i.message]);

describe("saveSyllabusSchema", () => {
  it("tidies texts: one-line titles, multi-line notes keep their lines, empty notes are null", () => {
    const r = saveSyllabusSchema.parse({
      courseId: COURSE,
      version: 0,
      lessons: [lesson({ title: "  Bài   1 ", vocabulary: " apple \r\n banana \n\n\n\n cat ", grammar: "   ", plannedExercises: [{ title: " Viết ", instructions: "  " }] })],
    });
    expect(r.lessons[0]).toMatchObject({ title: "Bài 1", vocabulary: "apple\nbanana\n\ncat", grammar: null, skills: null });
    expect(r.lessons[0].plannedExercises).toEqual([{ title: "Viết", instructions: null }]);
  });

  it("accepts only http(s) links without credentials", () => {
    const at = (url: string) => issues({ courseId: COURSE, version: 1, lessons: [lesson({ materials: [{ label: "x", url }] })] });
    expect(at("https://example.com/a")).toBeUndefined();
    expect(at("http://example.com/a")).toBeUndefined();
    expect(at("javascript:alert(1)")).toEqual([["lessons.0.materials.0.url", "syllabus.invalid_link"]]);
    expect(at("https://user:pw@example.com/")).toEqual([["lessons.0.materials.0.url", "syllabus.invalid_link"]]);
    expect(at("example.com")).toEqual([["lessons.0.materials.0.url", "syllabus.invalid_link"]]);
  });

  it("requires a title, caps the lesson count and refuses a repeated lesson id", () => {
    expect(issues({ courseId: COURSE, version: 1, lessons: [lesson({ title: " " })] })).toEqual([["lessons.0.title", "validation.required"]]);
    expect(issues({ courseId: COURSE, version: 1, lessons: Array.from({ length: MAX_LESSONS + 1 }, () => lesson()) })).toEqual([["lessons", "syllabus.too_many_lessons"]]);
    expect(saveSyllabusSchema.safeParse({ courseId: COURSE, version: 1, lessons: [lesson({ id: L1 }), lesson({ id: L1 })] }).success).toBe(false);
    expect(saveSyllabusSchema.safeParse({ courseId: COURSE, version: 1, lessons: [lesson({ extra: 1 })] }).success).toBe(false);
  });
});

describe("reading stored JSON", () => {
  it("keeps what fits and drops unsafe links", () => {
    expect(readMaterials([{ label: "A", url: "https://example.com" }, { url: "javascript:x" }, { label: null, url: "http://e.com" }, 3])).toEqual([
      { label: "A", url: "https://example.com" },
      { label: "", url: "http://e.com" },
    ]);
    expect(readMaterials("x")).toEqual([]);
    expect(readExercises([{ title: "T", instructions: "I" }, { title: "U", instructions: null }, { x: 1 }])).toEqual([
      { title: "T", instructions: "I" },
      { title: "U", instructions: null },
    ]);
  });
});
