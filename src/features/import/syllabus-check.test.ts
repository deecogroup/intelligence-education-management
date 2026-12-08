import { describe, expect, it } from "vitest";
import { checkSyllabusRows, lessonFromData, lessonOrder, parseExercises, parseMaterials, summarizeSyllabus } from "./syllabus-check";
import type { ColumnMapping } from "./mapping";

const MAPPING: ColumnMapping = ["lessonNumber", "lessonTitle", "lessonVocabulary", "lessonMaterials", "lessonExercises"];
const row = (rowNumber: number, ...cells: string[]) => ({ rowNumber, cells });
const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);

describe("syllabus import check (#91)", () => {
  it("reads a lesson row, keeping line breaks in long text", () => {
    const [r] = checkSyllabusRows([row(2, "Bài 1", "  Chào   hỏi (mẫu) ", "hello\r\nhi", "", "Bài tập 1\nBài tập 2")], MAPPING);
    expect(r).toMatchObject({ result: "ready", action: "create", actions: ["create", "skip"], problems: [] });
    expect(r.data).toEqual({ lessonNumber: "1", lessonTitle: "Chào hỏi (mẫu)", lessonVocabulary: "hello\nhi", lessonExercises: "Bài tập 1\nBài tập 2" });
    expect(lessonFromData(r.data)).toEqual({
      title: "Chào hỏi (mẫu)",
      vocabulary: "hello\nhi",
      grammar: null,
      skills: null,
      materials: [],
      plannedExercises: [
        { title: "Bài tập 1", instructions: null },
        { title: "Bài tập 2", instructions: null },
      ],
    });
  });

  it("requires a title and refuses an unreadable lesson number", () => {
    const [a, b] = checkSyllabusRows([row(2, "1", ""), row(3, "một", "Gia đình (mẫu)")], MAPPING);
    expect(a.result).toBe("error");
    expect(codes(a)).toEqual(["required"]);
    expect(codes(b)).toEqual(["invalidLessonNumber"]);
    expect(a.action).toBeNull();
    expect(a.actions).toEqual(["skip"]);
  });

  it("numbers lessons in file order when no row has a number", () => {
    const rows = checkSyllabusRows([row(2, "", "A (mẫu)"), row(3, "", "B (mẫu)")], MAPPING);
    expect(rows.every((r) => r.result === "ready")).toBe(true);
  });

  it("needs a number on every row once one row has one, and flags a repeated number on both rows", () => {
    const rows = checkSyllabusRows([row(2, "1", "A (mẫu)"), row(3, "", "B (mẫu)"), row(4, "1", "C (mẫu)")], MAPPING);
    expect(codes(rows[0])).toEqual(["lessonNumberRepeated"]);
    expect(rows[0].problems[0].otherRow).toBe(4);
    expect(codes(rows[1])).toEqual(["lessonNumberMissing"]);
    expect(codes(rows[2])).toEqual(["lessonNumberRepeated"]);
    expect(rows[2].problems[0].otherRow).toBe(2);
  });

  it("refuses a title that is too long", () => {
    const [r] = checkSyllabusRows([row(2, "", "x".repeat(201))], MAPPING);
    expect(codes(r)).toEqual(["tooLong"]);
  });

  it("keeps http(s) material links only, with the text before them as the name", () => {
    expect(parseMaterials("Sách mẫu: https://example.com/a\nftp://example.com/b\nhttp://example.com/c")).toEqual({
      materials: [
        { label: "Sách mẫu", url: "https://example.com/a" },
        { label: "", url: "http://example.com/c" },
      ],
      ignored: 1,
      over: 0,
    });
    const [r] = checkSyllabusRows([row(2, "", "A (mẫu)", "", "javascript:alert(1)")], MAPPING);
    expect(r.result).toBe("warning");
    expect(codes(r)).toEqual(["linkIgnored"]);
    expect(lessonFromData(r.data).materials).toEqual([]);
  });

  it("keeps at most 20 exercises and links per lesson, with a warning; a long exercise is an error", () => {
    const many = Array.from({ length: 25 }, (_, i) => `Bài ${i}`).join("\n");
    expect(parseExercises(many)).toHaveLength(20);
    const links = Array.from({ length: 22 }, (_, i) => `https://example.com/${i}`).join("\n");
    expect(parseMaterials(links)).toMatchObject({ ignored: 0, over: 2 });
    const [r] = checkSyllabusRows([row(2, "", "A (mẫu)", "", links, many)], MAPPING);
    expect(codes(r)).toEqual(["tooManyItems", "tooManyItems"]);
    expect(r.result).toBe("warning");
    const [long] = checkSyllabusRows([row(2, "", "A (mẫu)", "", "", "x".repeat(201))], MAPPING);
    expect(codes(long)).toEqual(["tooLong"]);
  });

  it("orders lessons by number when the file has them, else by row", () => {
    const rows = [
      { rowNumber: 2, data: { lessonNumber: "3" } },
      { rowNumber: 3, data: { lessonNumber: "1" } },
      { rowNumber: 4, data: { lessonNumber: "2" } },
    ];
    expect(lessonOrder(rows).map((r) => r.rowNumber)).toEqual([3, 4, 2]);
    expect(lessonOrder([{ rowNumber: 5, data: {} }, { rowNumber: 2, data: {} }]).map((r) => r.rowNumber)).toEqual([2, 5]);
  });

  it("summarizes lessons to create, skipped and blocking rows with the course's lessons", () => {
    const rows = checkSyllabusRows([row(2, "1", "A (mẫu)"), row(3, "1", "B (mẫu)"), row(4, "2", "C (mẫu)")], MAPPING);
    const s = summarizeSyllabus(rows, { existingLessons: 4, taughtLessons: 1 });
    expect(s).toMatchObject({ total: 3, ready: 1, error: 2, duplicate: 2, blocking: 2, skipped: 0 });
    expect(s.syllabus).toEqual({ lessonsToCreate: 1, existingLessons: 4, taughtLessons: 1 });
    const skipped = rows.map((r) => (r.result === "error" ? { ...r, action: "skip" as const } : r));
    expect(summarizeSyllabus(skipped, { existingLessons: 0, taughtLessons: 0 })).toMatchObject({ skipped: 2, blocking: 0 });
  });
});
