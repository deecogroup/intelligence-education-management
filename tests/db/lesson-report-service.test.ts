// Lesson report service (issue #92): getLessonReport / saveLessonReport as each role, against
// the real policies and triggers. Pre-fill from the lesson (AC1) or what the previous session
// left (AC3), empty without a lesson (AC5), attendance first, the teacher's window and the
// managers' reason code (AC2), who saved it and the audit entry (AC4), 404 for another
// teacher's session and 403 for HR (AC6). Every fixture and save runs inside a rolled-back
// transaction: no lesson_report.* audit row is ever committed (older migrations' rollback tests).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { UserContext } from "@/db/context";
import { getLessonReport, saveLessonReport } from "@/features/lesson-reports/service";
import type { SaveLessonReportInput } from "@/features/lesson-reports/form";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, TB] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const sc = A.records.schedule;

function ctx(role: StaffRole, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const ME = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const OTHER = sc.classes.find((c) => c.code === "GT-B1")!.teacherId;
const lesson = (n: number) => sc.syllabusLessons.find((l) => l.courseId === COURSE.id && l.sequenceNo === n)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await withTenant(ctx("owner"), async (tx) => {
      await fn(tx);
      throw new Rollback();
    }, app.db);
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

type Spec = { status: "scheduled" | "taught" | "cancelled"; when: "past" | "recent" | "future"; lesson?: number | null; teacher?: string; substitute?: string | null };
let n = 0;
async function makeClass(tx: Tx, specs: Spec[]): Promise<{ classId: string; ids: string[] }> {
  await setRequestContext(tx, ctx("owner"));
  const code = `LRS-${++n}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${COURSE.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${ME.id}, '2020-01-01', 12, 'open') returning id`,
  );
  const ids: string[] = [];
  for (const [i, s] of specs.entries()) {
    const startsAt =
      s.when === "recent"
        ? sql`now() - interval '60 minutes' + make_interval(secs => ${i})`
        : sql`(${s.when === "past" ? "2020-01-01" : "2099-01-01"}::date + make_interval(days => ${i}) + time '03:00') at time zone 'UTC'`;
    const [row] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id,
                                     substitute_teacher_id, syllabus_lesson_id, status)
          values (${A.id}, ${B1}, ${c.id}, ${i + 1}, ${startsAt}, ${startsAt} + interval '90 minutes', ${s.teacher ?? ME.id},
                  ${s.substitute ?? null}, ${s.lesson ? lesson(s.lesson).id : null}, ${s.status}) returning id`,
    );
    ids.push(row.id);
  }
  return { classId: c.id, ids };
}

/** Runs as `c` (the request context switched in the same transaction). */
async function as<T>(tx: Tx, c: UserContext, fn: () => Promise<T>): Promise<T> {
  await setRequestContext(tx, c);
  return fn();
}
const save = (tx: Tx, c: UserContext, input: SaveLessonReportInput) => as(tx, c, () => saveLessonReport({ tx, jobs: { async sendDeliver() {} } }, c, input));
const get = (tx: Tx, c: UserContext, id: string) => as(tx, c, () => getLessonReport(tx, c, id));

function body(sessionId: string, over: Partial<SaveLessonReportInput> = {}): SaveLessonReportInput {
  return {
    sessionId,
    syllabusLessonId: null,
    version: null,
    coverage: "full",
    topic: "Chủ đề (mẫu)",
    content: { vocabulary: "từ mới (mẫu)", grammar: "", skills: "" },
    notCovered: [],
    carryOverNote: "",
    materials: [],
    teacherNote: "",
    exercises: [],
    ...over,
  };
}
async function audits(tx: Tx, entityId: string) {
  await setRequestContext(tx, ctx("owner"));
  return rows<{ action: string; data: Record<string, unknown>; actor_user_id: string }>(
    tx,
    sql`select action, data, actor_user_id from audit_log where entity_id = ${entityId} and action like 'lesson_report.%' order by id`,
  );
}

describe("pre-fill (AC1, AC5)", () => {
  it("starts from the session's syllabus lesson", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      const v = (await get(tx, ctx("teacher"), ids[0]))!;
      const l = lesson(1);
      expect(v.lesson).toEqual({ id: l.id, sequenceNo: 1, title: l.title });
      expect(v.form.topic).toBe(l.title);
      expect(v.form.coverage).toBe("full");
      expect(v.version).toBeNull();
      expect(v.canSave).toBe(true);
      expect(v.session.kind).toBe("teacher");
    });
  });

  it("starts empty without a lesson, and the topic is required", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: null }]);
      const v = (await get(tx, ctx("teacher"), ids[0]))!;
      expect(v.lesson).toBeNull();
      expect(v.form).toMatchObject({ topic: "", content: { vocabulary: null, grammar: null, skills: null }, materials: [] });
      const r = await save(tx, ctx("teacher"), body(ids[0], { topic: " " }));
      expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { topic: "validation.required" } } });
    });
  });
});

describe("save (AC2, AC4)", () => {
  it("the teacher saves in the window: who and when are stored, one lesson_report.saved entry; a repeated save writes nothing", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      const t = ctx("teacher");
      const input = body(ids[0], { syllabusLessonId: lesson(1).id, teacherNote: "Cả lớp chăm chỉ (mẫu)", materials: [{ label: "Sách", url: "https://example.com/s" }] });
      const r = await save(tx, t, input);
      expect(r).toEqual({ ok: true, data: { version: 1, created: true, changed: true } });
      const [row] = await rows<{ id: string; saved_by: string; topic: string; teacher_note: string }>(
        tx,
        sql`select id, saved_by, topic, teacher_note from lesson_report where class_session_id = ${ids[0]}`,
      );
      expect(row).toMatchObject({ saved_by: t.userId, topic: "Chủ đề (mẫu)", teacher_note: "Cả lớp chăm chỉ (mẫu)" });
      const again = await save(tx, t, { ...input, version: 1 });
      expect(again).toEqual({ ok: true, data: { version: 1, created: false, changed: false } });
      const a = await audits(tx, row.id);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({
        action: "lesson_report.saved",
        actor_user_id: t.userId,
        data: { syllabusLessonId: lesson(1).id, coverage: "full", created: true, fields: ["syllabusLessonId", "coverage", "topic", "coveredContent", "materials", "teacherNote"] },
      });
      // Never the texts.
      expect(JSON.stringify(a[0].data)).not.toContain("chăm chỉ");
    });
  });

  it("refuses a stale version and a lesson that changed since the form loaded", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      const t = ctx("teacher");
      expect(await save(tx, t, body(ids[0], { syllabusLessonId: lesson(2).id }))).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await save(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id }))).toMatchObject({ ok: true });
      expect(await save(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id, topic: "Khác (mẫu)" }))).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await save(tx, t, body(ids[0], { version: 1, topic: "Khác (mẫu)" }))).toEqual({ ok: true, data: { version: 2, created: false, changed: true } });
    });
  });

  it("needs attendance first", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "scheduled", when: "recent", lesson: 1 }]);
      const v = (await get(tx, ctx("teacher"), ids[0]))!;
      expect(v.readOnlyReason).toBe("not_taught");
      expect(await save(tx, ctx("teacher"), body(ids[0], { syllabusLessonId: lesson(1).id }))).toMatchObject({ ok: false, error: { code: "lesson_report.attendance_first" } });
    });
  });

  it("after the window: read-only for the teacher; the branch manager corrects with a reason", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "past", lesson: 1 }]);
      const v = (await get(tx, ctx("teacher"), ids[0]))!;
      expect(v.readOnlyReason).toBe("closed");
      expect(await save(tx, ctx("teacher"), body(ids[0], { syllabusLessonId: lesson(1).id }))).toMatchObject({ ok: false, error: { code: "lesson_report.closed" } });
      const m = ctx("branch_manager");
      const mv = (await get(tx, m, ids[0]))!;
      expect(mv).toMatchObject({ canSave: true, correctionNeedsReason: true });
      expect(await save(tx, m, body(ids[0], { syllabusLessonId: lesson(1).id }))).toMatchObject({ ok: false, error: { code: "lesson_report.reason_required" } });
      const r = await save(tx, m, body(ids[0], { syllabusLessonId: lesson(1).id, reasonCode: "late_report" }));
      expect(r).toMatchObject({ ok: true, data: { created: true } });
      const [row] = await rows<{ id: string }>(tx, sql`select id from lesson_report where class_session_id = ${ids[0]}`);
      expect((await audits(tx, row.id))[0]).toMatchObject({
        action: "lesson_report.corrected",
        data: { previousCoverage: null, coverage: "full", created: true, afterWindow: true, reasonCode: "late_report" },
      });
    });
  });

  it("the owner inside the window: lesson_report.corrected without a reason", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      const o = ctx("owner");
      expect((await get(tx, o, ids[0]))!.correctionNeedsReason).toBe(false);
      expect(await save(tx, o, body(ids[0], { syllabusLessonId: lesson(1).id }))).toMatchObject({ ok: true, data: { created: true } });
      const [row] = await rows<{ id: string }>(tx, sql`select id from lesson_report where class_session_id = ${ids[0]}`);
      const [a] = await audits(tx, row.id);
      expect(a).toMatchObject({ action: "lesson_report.corrected", data: { created: true, afterWindow: false, previousCoverage: null } });
      expect(a.data).not.toHaveProperty("reasonCode");
    });
  });

  it("a cancelled session has no report", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "cancelled", when: "recent", lesson: 1 }]);
      expect((await get(tx, ctx("owner"), ids[0]))!.readOnlyReason).toBe("cancelled");
      expect(await save(tx, ctx("owner"), body(ids[0]))).toMatchObject({ ok: false, error: { code: "lesson_report.session_cancelled" } });
    });
  });
});

describe("partly covered (AC3)", () => {
  it("the parts not covered carry over to the next session's pre-fill, which repeats the lesson", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [
        { status: "taught", when: "recent", lesson: 1 },
        { status: "scheduled", when: "future", lesson: 2 },
      ]);
      const t = ctx("teacher");
      expect(
        await save(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id, coverage: "partial", content: { vocabulary: "a", grammar: "Thì hiện tại (mẫu)", skills: "" }, notCovered: [] })),
      ).toMatchObject({ ok: false, error: { code: "lesson_report.carry_over_required" } });
      expect(
        await save(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id, coverage: "partial", content: { vocabulary: "a", grammar: "Thì hiện tại (mẫu)", skills: "" }, notCovered: ["grammar"], carryOverNote: "Trang 5 (mẫu)" })),
      ).toMatchObject({ ok: true });
      const [stored] = await rows<{ covered_content: unknown; carry_over: unknown }>(tx, sql`select covered_content, carry_over from lesson_report where class_session_id = ${ids[0]}`);
      expect(stored).toEqual({ covered_content: { vocabulary: "a" }, carry_over: { grammar: "Thì hiện tại (mẫu)", note: "Trang 5 (mẫu)" } });
      const next = (await get(tx, ctx("owner"), ids[1]))!;
      expect(next.lesson?.id).toBe(lesson(1).id);
      expect(next.carriedOver).toEqual({ parts: { grammar: "Thì hiện tại (mẫu)" }, note: "Trang 5 (mẫu)", sameLesson: true });
      expect(next.form.content).toEqual({ vocabulary: null, grammar: "Thì hiện tại (mẫu)", skills: null });
      // The saved report reads back with the part ticked.
      const back = (await get(tx, t, ids[0]))!;
      expect(back.form).toMatchObject({ coverage: "partial", notCovered: ["grammar"], content: { vocabulary: "a", grammar: "Thì hiện tại (mẫu)" }, carryOverNote: "Trang 5 (mẫu)" });
    });
  });
});

describe("who (AC6, defaults row 40)", () => {
  it("another teacher's session is not found; the substitute writes; the covered class teacher reads only", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [
        { status: "taught", when: "recent", lesson: 1, teacher: OTHER },
        { status: "taught", when: "recent", lesson: 2, teacher: OTHER, substitute: ME.id },
        { status: "taught", when: "recent", lesson: 3, teacher: ME.id, substitute: OTHER },
      ]);
      const t = ctx("teacher");
      expect(await get(tx, t, ids[0])).toBeNull();
      expect(await save(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id }))).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect((await get(tx, t, ids[1]))!.session.kind).toBe("substitute");
      expect(await save(tx, t, body(ids[1], { syllabusLessonId: lesson(2).id }))).toMatchObject({ ok: true });
      expect((await get(tx, t, ids[2]))!.readOnlyReason).toBe("replaced");
      await expect(save(tx, t, body(ids[2], { syllabusLessonId: lesson(3).id }))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("HR is refused (403); the accountant reads only; another branch's staff do not find it", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      await expect(get(tx, ctx("hr"), ids[0])).rejects.toBeInstanceOf(ForbiddenError);
      expect((await get(tx, ctx("accountant"), ids[0]))!.readOnlyReason).toBe("role");
      await expect(save(tx, ctx("accountant"), body(ids[0]))).rejects.toBeInstanceOf(ForbiddenError);
      // A branch manager of branch 2 only, and another center's owner, do not find it.
      const m2 = { ...ctx("branch_manager"), branchIds: [A.branches[1].id] };
      expect(await get(tx, m2, ids[0])).toBeNull();
      expect(await save(tx, m2, body(ids[0]))).toMatchObject({ ok: false, error: { code: "not_found" } });
      const otherOwner = ctx("owner", TB);
      expect(await get(tx, otherOwner, ids[0])).toBeNull();
      expect(await save(tx, otherOwner, body(ids[0]))).toMatchObject({ ok: false, error: { code: "not_found" } });
      // Sales of branch 2 only.
      expect(await get(tx, ctx("sales"), ids[0])).toBeNull();
      await expect(save(tx, ctx("sales"), body(ids[0]))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});

describe("exercises (#93)", () => {
  const ex = (over: Record<string, unknown> = {}) => ({ id: null as string | null, title: "Bài tập (mẫu)", instructions: "", link: "", dueDate: "2099-12-31", ...over });
  const stored = (tx: Tx, sessionId: string) =>
    rows<{ id: string; title: string; due_date: string; sort_order: number; link: string | null }>(
      tx,
      sql`select id, title, due_date::text, sort_order, link from exercise where class_session_id = ${sessionId} order by sort_order`,
    );

  it("pre-ticks the planned exercises with the next session's day as the due date (AC1, AC2)", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [
        { status: "taught", when: "recent", lesson: 1 },
        { status: "scheduled", when: "future", lesson: 2 },
      ]);
      const v = (await get(tx, ctx("teacher"), ids[0]))!;
      expect(v.defaultDueDate).toBe("2099-01-02");
      expect(v.exercises).toEqual(lesson(1).plannedExercises.map((e) => ({ id: null, title: e.title, instructions: e.instructions, link: null, dueDate: "2099-01-02", ticked: true })));
    });
  });

  it("saves, edits, unticks and adds exercises with the report; lists 'exercises' in the audit fields", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      const t = ctx("teacher");
      expect(await save(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id, exercises: [ex({ title: "A (mẫu)" }), ex({ title: "B (mẫu)", link: "https://example.com/b" })] }))).toMatchObject({
        ok: true,
        data: { version: 1 },
      });
      const first = await stored(tx, ids[0]);
      expect(first.map((e) => [e.title, e.sort_order, e.link])).toEqual([
        ["A (mẫu)", 1, null],
        ["B (mẫu)", 2, "https://example.com/b"],
      ]);
      const v = (await get(tx, t, ids[0]))!;
      expect(v.exercises.filter((e) => e.ticked).map((e) => e.id)).toEqual(first.map((e) => e.id));

      // Only the exercises change: the report's version moves on; B unticked, A moved later, C added.
      const r = await save(tx, t, body(ids[0], { version: 1, exercises: [ex({ id: first[0].id, title: "A (mẫu)", dueDate: "2099-12-30" }), ex({ title: "C (mẫu)" })] }));
      expect(r).toEqual({ ok: true, data: { version: 2, created: false, changed: true } });
      expect((await stored(tx, ids[0])).map((e) => [e.title, e.due_date])).toEqual([
        ["A (mẫu)", "2099-12-30"],
        ["C (mẫu)", "2099-12-31"],
      ]);
      const [report] = await rows<{ id: string }>(tx, sql`select id from lesson_report where class_session_id = ${ids[0]}`);
      const a = await audits(tx, report.id);
      expect(a.map((x) => x.data.fields)).toEqual([["syllabusLessonId", "coverage", "topic", "coveredContent", "exercises"], ["exercises"]]);

      // An exercise removed meanwhile (stale id) refuses the save.
      expect(await save(tx, t, body(ids[0], { version: 2, exercises: [ex({ id: first[1].id })] }))).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("refuses a due date before the session's day (AC3)", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "past", lesson: 1 }]);
      const o = ctx("owner");
      const r = await save(tx, o, body(ids[0], { syllabusLessonId: lesson(1).id, reasonCode: "late_report", exercises: [ex({ dueDate: "2099-01-01" }), ex({ dueDate: "2019-12-31" })] }));
      expect(r).toMatchObject({
        ok: false,
        error: { code: "lesson_report.due_before_session", fields: { "exercises.1.dueDate": "lesson_report.due_before_session" }, meta: { date: "01/01/2020" } },
      });
      expect(await rows(tx, sql`select 1 from lesson_report where class_session_id = ${ids[0]}`)).toHaveLength(0);
    });
  });

  it("a link with a space is a field error on that link, not a database error", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1 }]);
      const r = await save(tx, ctx("teacher"), body(ids[0], { syllabusLessonId: lesson(1).id, exercises: [ex(), ex({ link: "https://example.com/tai lieu" })] }));
      expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { "exercises.1.link": "syllabus.invalid_link" } } });
    });
  });

  it("HR reads no exercise; another teacher's are not found", async () => {
    await rolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1, teacher: OTHER }]);
      expect(await save(tx, ctx("owner"), body(ids[0], { syllabusLessonId: lesson(1).id, exercises: [ex()] }))).toMatchObject({ ok: true });
      await setRequestContext(tx, ctx("hr"));
      expect(await rows(tx, sql`select 1 from exercise where class_session_id = ${ids[0]}`)).toHaveLength(0);
      await setRequestContext(tx, ctx("teacher"));
      expect(await rows(tx, sql`select 1 from exercise where class_session_id = ${ids[0]}`)).toHaveLength(0);
      expect(await get(tx, ctx("teacher"), ids[0])).toBeNull();
    });
  });
});

describe("the AI mark (#699, ADR 0031 section 9)", () => {
  const NOTE = "Bản tóm tắt (mẫu)";
  const saveWith = (tx: Tx, c: UserContext, input: SaveLessonReportInput, lessonSummaryOn: boolean) =>
    as(tx, c, () => saveLessonReport({ tx, lessonSummaryOn, jobs: { async sendDeliver() {} } }, c, input));
  const mark = async (tx: Tx, sessionId: string) =>
    (await rows<{ ai_assisted: boolean; teacher_note: string | null; version: number }>(tx, sql`select ai_assisted, teacher_note, version from lesson_report where class_session_id = ${sessionId}`))[0];
  const make = async (tx: Tx, over: Partial<Spec> = {}) => (await makeClass(tx, [{ status: "taught", when: "recent", lesson: 1, ...over }])).ids[0];

  it("a draft accepted by the teacher with the flag on is stored and audited; a hand-typed note is not marked", async () => {
    await rolledBack(async (tx) => {
      const ids = [await make(tx), await make(tx)];
      const t = ctx("teacher");
      expect(await saveWith(tx, t, body(ids[0], { syllabusLessonId: lesson(1).id, teacherNote: NOTE, aiAssisted: true }), true)).toMatchObject({ ok: true });
      expect(await mark(tx, ids[0])).toMatchObject({ ai_assisted: true, teacher_note: NOTE });
      const [id] = await rows<{ id: string }>(tx, sql`select id from lesson_report where class_session_id = ${ids[0]}`);
      expect((await audits(tx, id.id))[0].data.fields).toContain("aiAssisted");
      expect(await saveWith(tx, t, body(ids[1], { syllabusLessonId: lesson(1).id, teacherNote: NOTE }), true)).toMatchObject({ ok: true });
      expect(await mark(tx, ids[1])).toMatchObject({ ai_assisted: false });
    });
  });

  it("the same text with a new mark is a change and is saved", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const t = ctx("teacher");
      const first = body(id, { syllabusLessonId: lesson(1).id, teacherNote: NOTE });
      expect(await saveWith(tx, t, first, true)).toMatchObject({ ok: true, data: { version: 1 } });
      expect(await saveWith(tx, t, { ...first, version: 1, aiAssisted: true }, true)).toEqual({ ok: true, data: { version: 2, created: false, changed: true } });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: true, version: 2 });
    });
  });

  it("a stored mark stays whatever the form sends, also when the owner or a manager corrects; a flag off does not matter then", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const first = body(id, { syllabusLessonId: lesson(1).id, teacherNote: NOTE, aiAssisted: true });
      expect(await saveWith(tx, ctx("teacher"), first, true)).toMatchObject({ ok: true });
      expect(await saveWith(tx, ctx("teacher"), { ...first, version: 1, teacherNote: `${NOTE} sửa`, aiAssisted: false }, false)).toMatchObject({ ok: true, data: { version: 2 } });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: true });
      const fix = { ...first, version: 2, teacherNote: `${NOTE} sửa lần hai`, aiAssisted: false };
      expect(await saveWith(tx, ctx("owner"), fix, false)).toMatchObject({ ok: true, data: { version: 3 } });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: true });
      expect(await saveWith(tx, ctx("branch_manager"), { ...fix, version: 3, teacherNote: `${NOTE} ba` }, false)).toMatchObject({ ok: true });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: true });
    });
  });

  it("an empty note clears the mark (also when the form sends true); a new note after that is not marked", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const t = ctx("teacher");
      const first = body(id, { syllabusLessonId: lesson(1).id, teacherNote: NOTE, aiAssisted: true });
      await saveWith(tx, t, first, true);
      expect(await saveWith(tx, t, { ...first, version: 1, teacherNote: "  ", aiAssisted: true }, true)).toMatchObject({ ok: true, data: { version: 2 } });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: false });
      expect(await saveWith(tx, t, { ...first, version: 2, teacherNote: "Viết lại (mẫu)", aiAssisted: false }, true)).toMatchObject({ ok: true });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: false });
    });
  });

  it("a new mark with the flag off answers lesson_summary.off and stores nothing", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const r = await saveWith(tx, ctx("teacher"), body(id, { syllabusLessonId: lesson(1).id, teacherNote: NOTE, aiAssisted: true }), false);
      expect(r).toMatchObject({ ok: false, error: { code: "lesson_summary.off" } });
      expect(await mark(tx, id)).toBeUndefined();
    });
  });

  it("an owner or a manager cannot set a new mark (403), and nothing is stored", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const input = body(id, { syllabusLessonId: lesson(1).id, teacherNote: NOTE, aiAssisted: true });
      for (const role of ["owner", "branch_manager"] as const)
        await expect(saveWith(tx, ctx(role), input, true)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await mark(tx, id)).toBeUndefined();
      // A text without the mark by a manager is still saved (the mark is not theirs to set, not the note).
      expect(await saveWith(tx, ctx("owner"), { ...input, aiAssisted: false, reasonCode: "late_report" }, true)).toMatchObject({ ok: true });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: false });
    });
  });

  it("the substitute of a session sets the mark (the teacher it is covered for is not the one writing)", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx, { teacher: OTHER, substitute: ME.id });
      const input = body(id, { syllabusLessonId: lesson(1).id, teacherNote: NOTE, aiAssisted: true });
      expect(await saveWith(tx, ctx("teacher"), input, true)).toMatchObject({ ok: true });
      expect(await mark(tx, id)).toMatchObject({ ai_assisted: true, teacher_note: NOTE });
    });
  });
});
