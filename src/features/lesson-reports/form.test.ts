import { describe, expect, it } from "vitest";
import {
  carryOverMissing,
  changedFields,
  exerciseDrafts,
  exercisesChanged,
  firstDueBefore,
  planExercises,
  fromStored,
  prefillForm,
  readCarryOver,
  saveLessonReportSchema,
  storedFromRow,
  toStored,
} from "./form";

const SESSION = "00000000-0000-4000-8000-000000000001";
const LESSON = "00000000-0000-4000-8000-000000000002";

const input = (over: Record<string, unknown> = {}) => ({
  sessionId: SESSION,
  syllabusLessonId: LESSON,
  version: null,
  coverage: "full",
  topic: "  Chào hỏi  (mẫu) ",
  content: { vocabulary: "hello\r\nhi", grammar: "", skills: "nói" },
  notCovered: [],
  carryOverNote: "",
  materials: [],
  teacherNote: "",
  exercises: [],
  ...over,
});

describe("saveLessonReportSchema", () => {
  it("normalises texts and turns empty ones into null", () => {
    const r = saveLessonReportSchema.parse(input());
    expect(r.topic).toBe("Chào hỏi (mẫu)");
    expect(r.content).toEqual({
      vocabulary: "hello\nhi",
      grammar: null,
      skills: "nói",
    });
    expect(r.teacherNote).toBeNull();
    expect(r.carryOverNote).toBeNull();
  });

  it("requires a topic (AC5)", () => {
    const r = saveLessonReportSchema.safeParse(input({ topic: "   " }));
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({
      path: ["topic"],
      message: "validation.required",
    });
  });

  it("accepts http(s) links only and at most 20 materials", () => {
    expect(
      saveLessonReportSchema.safeParse(
        input({ materials: [{ label: "x", url: "javascript:alert(1)" }] }),
      ).success,
    ).toBe(false);
    expect(
      saveLessonReportSchema.safeParse(
        input({ materials: [{ label: "x", url: "https://example.com/a" }] }),
      ).success,
    ).toBe(true);
    const many = Array.from({ length: 21 }, () => ({
      label: "x",
      url: "https://example.com/",
    }));
    expect(
      saveLessonReportSchema.safeParse(input({ materials: many })).success,
    ).toBe(false);
  });

  it("refuses unknown keys and reason codes", () => {
    expect(
      saveLessonReportSchema.safeParse(input({ savedBy: SESSION })).success,
    ).toBe(false);
    expect(
      saveLessonReportSchema.safeParse(input({ reasonCode: "because" }))
        .success,
    ).toBe(false);
    expect(
      saveLessonReportSchema.safeParse(input({ reasonCode: "entry_error" }))
        .success,
    ).toBe(true);
  });
});

describe("toStored / fromStored", () => {
  it("keeps every part covered when the lesson was fully covered", () => {
    const s = toStored(
      saveLessonReportSchema.parse(
        input({ notCovered: ["skills"], carryOverNote: "x" }),
      ),
    );
    expect(s).toMatchObject({
      coverage: "full",
      coveredContent: { vocabulary: "hello\nhi", skills: "nói" },
      carryOver: null,
    });
  });

  it("moves the parts not covered to carry_over (AC3) and reads them back", () => {
    const s = toStored(
      saveLessonReportSchema.parse(
        input({
          coverage: "partial",
          notCovered: ["skills"],
          carryOverNote: "trang 5",
        }),
      ),
    );
    expect(s.coveredContent).toEqual({ vocabulary: "hello\nhi" });
    expect(s.carryOver).toEqual({ skills: "nói", note: "trang 5" });
    expect(carryOverMissing(s)).toBe(false);
    const back = fromStored({ ...s, teacherNote: null });
    expect(back.content).toEqual({
      vocabulary: "hello\nhi",
      grammar: null,
      skills: "nói",
    });
    expect(back.notCovered).toEqual(["skills"]);
    expect(back.carryOverNote).toBe("trang 5");
  });

  it("needs a part or a note when partly covered", () => {
    const s = toStored(
      saveLessonReportSchema.parse(
        input({ coverage: "partial", notCovered: ["grammar"] }),
      ),
    );
    // Grammar is empty: nothing is left to carry over.
    expect(carryOverMissing(s)).toBe(true);
  });
});

describe("prefillForm", () => {
  const lesson = {
    id: LESSON,
    title: "Bài chào hỏi",
    vocabulary: "hello",
    grammar: "to be",
    skills: "nghe",
    materials: [
      { label: "Sách", url: "https://example.com/b" },
      { url: "ftp://x" },
    ],
  };

  it("starts from the session's lesson (AC1)", () => {
    expect(prefillForm(lesson, null)).toEqual({
      coverage: "full",
      topic: "Bài chào hỏi",
      content: { vocabulary: "hello", grammar: "to be", skills: "nghe" },
      notCovered: [],
      carryOverNote: null,
      materials: [{ label: "Sách", url: "https://example.com/b" }],
      teacherNote: null,
      aiAssisted: false,
    });
  });

  it("starts empty without a lesson (AC5)", () => {
    expect(prefillForm(null, null)).toMatchObject({
      topic: "",
      content: { vocabulary: null, grammar: null, skills: null },
      materials: [],
    });
  });

  it("keeps only the parts left when the previous session left part of this lesson (AC3)", () => {
    const f = prefillForm(lesson, {
      lessonId: LESSON,
      value: { parts: { grammar: "to be (phủ định)" }, note: null },
    });
    expect(f.content).toEqual({
      vocabulary: null,
      grammar: "to be (phủ định)",
      skills: null,
    });
  });

  it("keeps the lesson's content when the carry-over is of another lesson or only a note", () => {
    expect(
      prefillForm(lesson, {
        lessonId: SESSION,
        value: { parts: { grammar: "x" }, note: null },
      }).content.vocabulary,
    ).toBe("hello");
    expect(
      prefillForm(lesson, {
        lessonId: LESSON,
        value: { parts: {}, note: "trang 5" },
      }).content.vocabulary,
    ).toBe("hello");
  });
});

describe("readCarryOver", () => {
  it("reads stored objects leniently", () => {
    expect(readCarryOver(null)).toBeNull();
    expect(readCarryOver({})).toBeNull();
    expect(readCarryOver([1])).toBeNull();
    expect(readCarryOver({ grammar: "a", other: 1 })).toEqual({
      parts: { grammar: "a" },
      note: null,
    });
  });
});

describe("changedFields", () => {
  const base = toStored(saveLessonReportSchema.parse(input()));

  it("lists every filled field of a new report", () => {
    expect(changedFields(null, { ...base, syllabusLessonId: LESSON })).toEqual([
      "syllabusLessonId",
      "coverage",
      "topic",
      "coveredContent",
    ]);
    expect(
      changedFields(null, {
        ...base,
        coveredContent: {},
        syllabusLessonId: null,
        teacherNote: "x",
      }),
    ).toEqual(["coverage", "topic", "teacherNote"]);
  });

  it("lists only what changed, and nothing for the same values", () => {
    const stored = storedFromRow({ ...base, teacherNote: null });
    expect(
      changedFields(
        { ...stored, syllabusLessonId: LESSON },
        { ...base, syllabusLessonId: LESSON },
      ),
    ).toEqual([]);
    const partial = toStored(
      saveLessonReportSchema.parse(
        input({ coverage: "partial", notCovered: ["skills"] }),
      ),
    );
    expect(
      changedFields(
        { ...stored, syllabusLessonId: LESSON },
        { ...partial, syllabusLessonId: LESSON },
      ),
    ).toEqual(["coverage", "coveredContent", "carryOver"]);
  });
});

describe("aiAssisted (#699, ADR 0031 section 9)", () => {
  const base = toStored(saveLessonReportSchema.parse(input({ teacherNote: "Cả lớp học tốt (mẫu)" })));

  it("defaults to false, is read back and carried by toStored and storedFromRow", () => {
    expect(saveLessonReportSchema.parse(input()).aiAssisted).toBe(false);
    expect(saveLessonReportSchema.safeParse(input({ aiAssisted: "yes" })).success).toBe(false);
    const marked = toStored(saveLessonReportSchema.parse(input({ teacherNote: "x", aiAssisted: true })));
    expect(marked.aiAssisted).toBe(true);
    expect(storedFromRow(marked).aiAssisted).toBe(true);
    expect(fromStored(marked).aiAssisted).toBe(true);
  });

  it("is a change of its own: the same note with a new mark is not 'nothing changed'", () => {
    const stored = { ...storedFromRow(base), syllabusLessonId: LESSON };
    expect(changedFields(stored, { ...base, syllabusLessonId: LESSON })).toEqual([]);
    expect(changedFields(stored, { ...base, aiAssisted: true, syllabusLessonId: LESSON })).toEqual(["aiAssisted"]);
    expect(changedFields({ ...stored, aiAssisted: true }, { ...base, syllabusLessonId: LESSON })).toEqual(["aiAssisted"]);
  });

  it("is listed for a new marked report", () => {
    expect(changedFields(null, { ...base, aiAssisted: true, coveredContent: {}, syllabusLessonId: null })).toEqual([
      "coverage",
      "topic",
      "teacherNote",
      "aiAssisted",
    ]);
  });
});

describe("exercises (#93)", () => {
  const EX = "00000000-0000-4000-8000-0000000000e1";
  const planned = [
    { title: "Bài tập 1", instructions: "Làm trang 5" },
    { title: "Bài tập 2" },
  ];

  it("a new report lists the planned exercises ticked with the default due date (AC1, AC2)", () => {
    expect(exerciseDrafts(null, planned, "2026-12-15")).toEqual([
      {
        id: null,
        title: "Bài tập 1",
        instructions: "Làm trang 5",
        link: null,
        dueDate: "2026-12-15",
        ticked: true,
      },
      {
        id: null,
        title: "Bài tập 2",
        instructions: null,
        link: null,
        dueDate: "2026-12-15",
        ticked: true,
      },
    ]);
    expect(exerciseDrafts(null, "not an array", null)).toEqual([]);
  });

  it("a saved report lists its exercises ticked, then planned ones it lacks unticked", () => {
    const stored = [
      {
        id: EX,
        title: "Bài tập 1",
        instructions: null,
        link: "https://example.com/x",
        dueDate: "2026-12-20",
      },
    ];
    expect(exerciseDrafts(stored, planned, null)).toEqual([
      { ...stored[0], ticked: true },
      {
        id: null,
        title: "Bài tập 2",
        instructions: null,
        link: null,
        dueDate: null,
        ticked: false,
      },
    ]);
  });

  it("plans inserts, updates of changed rows only, and deletes of unticked ones", () => {
    const stored = [
      {
        id: EX,
        title: "A",
        instructions: null,
        link: null,
        dueDate: "2026-12-20",
        sortOrder: 1,
      },
      {
        id: SESSION,
        title: "B",
        instructions: null,
        link: null,
        dueDate: "2026-12-20",
        sortOrder: 2,
      },
    ];
    const same = planExercises(stored, [
      {
        id: EX,
        title: "A",
        instructions: null,
        link: null,
        dueDate: "2026-12-20",
      },
      {
        id: SESSION,
        title: "B",
        instructions: null,
        link: null,
        dueDate: "2026-12-20",
      },
    ]);
    expect(exercisesChanged(same)).toBe(false);
    const p = planExercises(stored, [
      {
        id: EX,
        title: "A",
        instructions: null,
        link: null,
        dueDate: "2026-12-21",
      },
      {
        id: null,
        title: "C",
        instructions: null,
        link: null,
        dueDate: "2026-12-20",
      },
    ]);
    expect(p.updates.map((u) => [u.id, u.dueDate, u.sortOrder])).toEqual([
      [EX, "2026-12-21", 1],
    ]);
    expect(p.inserts.map((u) => [u.title, u.sortOrder])).toEqual([["C", 2]]);
    expect(p.deletes).toEqual([SESSION]);
    expect(
      planExercises(stored, [
        {
          id: LESSON,
          title: "X",
          instructions: null,
          link: null,
          dueDate: "2026-12-20",
        },
      ]).unknownIds,
    ).toBe(true);
  });

  it("finds an exercise due before the session's day (AC3)", () => {
    expect(
      firstDueBefore(
        [{ dueDate: "2026-12-08" }, { dueDate: "2026-12-07" }],
        "2026-12-08",
      ),
    ).toBe(1);
    expect(
      firstDueBefore(
        [{ dueDate: "2026-12-08" }, { dueDate: null }],
        "2026-12-08",
      ),
    ).toBe(-1);
  });

  it("validates exercise input: title required, http(s) link or empty, a real date", () => {
    const ex = (over: Record<string, unknown>) =>
      saveLessonReportSchema.safeParse(
        input({
          exercises: [
            {
              id: null,
              title: "Bài",
              instructions: "",
              link: "",
              dueDate: "2026-12-10",
              ...over,
            },
          ],
        }),
      );
    expect(ex({}).data?.exercises[0]).toEqual({
      id: null,
      title: "Bài",
      instructions: null,
      link: null,
      dueDate: "2026-12-10",
    });
    expect(ex({ title: " " }).success).toBe(false);
    expect(ex({ link: "javascript:alert(1)" }).success).toBe(false);
    // new URL() accepts a space; the database's exercise_link_check does not.
    expect(
      ex({ link: "https://example.com/a b" }).error?.issues[0],
    ).toMatchObject({
      path: ["exercises", 0, "link"],
      message: "syllabus.invalid_link",
    });
    expect(ex({ dueDate: "2026-02-30" }).success).toBe(false);
  });
});
