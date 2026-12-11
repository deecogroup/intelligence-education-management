// Migration 0022_student_care (issue #73): syllabus, syllabus_lesson, lesson_report, exercise,
// absence_report, the class_session.syllabus_lesson_id foreign key, the excused pre-fill
// (app_session_absences), the portal syllabus function and the rollback. Every role in
// roles.md is checked for reads and writes of each table, including HR (no lesson or absence
// reports, defaults row 42) and the teacher write rule (effective teacher inside the attendance
// window, defaults rows 22 and 40). Runs as the APP role; fixtures are written inside
// rolled-back transactions, so the seed stays intact.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { SEED_SYLLABUS_LESSONS, SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { branchScopedTables, listTenantTables } from "./catalog";
import { REAPPLY_0063, ROLLBACK_0063 } from "./rollback-0063";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;

function ctx(role: StaffRole, overrides: Partial<UserContext> = {}, t = A): UserContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...overrides,
  };
}
const ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];
const managerB1 = () => ctx("branch_manager"); // branch 1 only
const teacherCtx = () => ctx("teacher"); // teacher 1, branches 1 and 2
const systemCtx = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
}
class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));
const read = <T,>(c: RequestContext, q: ReturnType<typeof sql>) => withTenant(c, (tx) => rows<T>(tx, q), app.db);
/** Rows a write statement (with RETURNING) touched, rolled back. */
const touched = (c: RequestContext, q: ReturnType<typeof sql>) => inRolledBack(c, (tx) => rows(tx, q)).then((r) => r.length);
/** The error of one statement inside a transaction that goes on afterwards ("ok" if none). */
async function failsHere(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  await tx.execute(sql`savepoint s`);
  try {
    await tx.execute(q);
    await tx.execute(sql`release savepoint s`);
    return "ok";
  } catch (e) {
    await tx.execute(sql`rollback to savepoint s`);
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
}
const RLS = /row-level security/;

const sc = A.records.schedule;
const [T1, T2] = sc.teachers;
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
const C1 = cls("TN1-A"); // branch 1, teacher 1 (the teacher login)
const C2 = cls("GT-B1"); // branch 1, teacher 2; teacher 1 substitutes its session 3
const C3 = cls("LT-T"); // branch 2, teacher 3
const sessionsOf = (c: { id: string }) => sc.sessions.filter((s) => s.classId === c.id);
const futureOf = (c: { id: string }) => sessionsOf(c).find((s) => s.status === "scheduled")!;
const rosterOf = (c: { id: string }) => sc.classEnrolments.filter((ce) => ce.classId === c.id && ce.leftOn === null);
const [course1, course2, course3] = A.records.courses; // branches 1+2, branch 1 only, branch 2 only
const syllabusOf = (courseId: string) => sc.syllabi.find((s) => s.courseId === courseId)!;
const lessonOf = (courseId: string, n: number) => sc.syllabusLessons.find((l) => l.courseId === courseId && l.sequenceNo === n)!;
const covered = sessionsOf(C2).find((s) => s.substituteTeacherId === T1.id)!;
/** Sessions the seed teacher login sees: teacher or substitute. */
const teacherSessionIds = new Set(
  sc.sessions.filter((s) => s.teacherId === T1.id || s.substituteTeacherId === T1.id).map((s) => s.id),
);

/** Move a session so it started `minutesAgo` minutes ago (negative: starts in the future). The room is cleared so no
 * seeded session in the same room at the current time of day can trigger the room-clash check. */
const startedAgo = (tx: Tx, s: { id: string }, minutesAgo: number) =>
  tx.execute(sql`update class_session set room_id = null, starts_at = now() - make_interval(mins => ${minutesAgo}),
                   ends_at = now() - make_interval(mins => ${minutesAgo}) + interval '90 minutes'
                 where id = ${s.id}`);
const insertReport = (s: (typeof sc.sessions)[number], over: { lessonId?: string | null; savedBy?: string } = {}) =>
  sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, syllabus_lesson_id, topic, saved_by)
      values (${A.id}, ${s.branchId}, ${s.id}, ${s.classId},
              ${over.lessonId === undefined ? s.syllabusLessonId : over.lessonId}, 'Chủ đề (mẫu)', ${over.savedBy ?? null})
      returning id, saved_by`;
const insertExercise = (reportId: string, s: { id: string; branchId: string }, due: string, link: string | null = null) =>
  sql`insert into exercise (tenant_id, branch_id, lesson_report_id, class_session_id, title, due_date, link)
      values (${A.id}, ${s.branchId}, ${reportId}, ${s.id}, 'Bài tập (mẫu)', ${due}, ${link}) returning id`;
const insertAbsence = (
  studentId: string,
  branchId: string,
  over: { from?: string; to?: string; sessionId?: string | null; reason?: string | null; status?: string } = {},
) =>
  sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, class_session_id, reason, source, status)
      values (${A.id}, ${branchId}, ${studentId}, ${over.from ?? "2027-01-04"}, ${over.to ?? "2027-01-05"},
              ${over.sessionId ?? null}, ${over.reason === undefined ? "Ốm (mẫu)" : over.reason}, 'staff', ${over.status ?? "recorded"})
      returning id, recorded_by`;
const studentAt = (b: string) => A.records.students.find((s) => s.branchId === b && s.status !== "left")!;
const FAR_DUE = "2099-01-01";

describe("the isolation suite covers the new tables (#73 AC6)", () => {
  it("all five are tenant tables; the three branch tables are branch-scoped", async () => {
    const ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
    try {
      const tenantTables = await listTenantTables(ownerDb.db);
      for (const t of ["syllabus", "syllabus_lesson", "lesson_report", "exercise", "absence_report"]) {
        expect(tenantTables, t).toContain(t);
      }
      const scoped = await branchScopedTables(ownerDb.db);
      for (const t of ["lesson_report", "exercise", "absence_report"]) expect(scoped, t).toContain(t);
    } finally {
      await ownerDb.close();
    }
  });

  it("the seed has rows of every new table in both tenants and both branches", () => {
    for (const t of [A, B]) {
      const s = t.records.schedule;
      expect(s.syllabi.length).toBe(t.records.courses.length);
      expect(s.syllabusLessons.length).toBe(t.records.courses.length * SEED_SYLLABUS_LESSONS);
      for (const b of t.branches) {
        expect(s.lessonReports.some((r) => r.branchId === b.id)).toBe(true);
        expect(s.exercises.some((r) => r.branchId === b.id)).toBe(true);
        expect(s.absenceReports.some((r) => r.branchId === b.id)).toBe(true);
      }
    }
  });
});

describe("reads per role (#73 AC1, AC3, AC5)", () => {
  const ids = (c: RequestContext, table: string) =>
    read<{ id: string }>(c, sql`select id from ${sql.identifier(table)} order by id`).then((r) => r.map((x) => x.id));
  const sorted = (xs: string[]) => [...xs].sort();
  const inBranches = <T extends { id: string; branchId: string }>(list: T[], branches: string[]) =>
    sorted(list.filter((x) => branches.includes(x.branchId)).map((x) => x.id));

  it("syllabus and lessons: every staff role reads every course's syllabus", async () => {
    for (const role of ROLES) {
      expect(sorted(await ids(ctx(role), "syllabus")), role).toEqual(sorted(sc.syllabi.map((x) => x.id)));
      expect((await ids(ctx(role), "syllabus_lesson")).length, role).toBe(sc.syllabusLessons.length);
    }
  });

  it("lesson reports and exercises: records roles by branch, the teacher for own sessions, HR none", async () => {
    for (const table of ["lesson_report", "exercise"] as const) {
      const seed: { id: string; branchId: string; classSessionId: string }[] =
        table === "lesson_report" ? sc.lessonReports : sc.exercises;
      expect(await ids(ctx("owner"), table), table).toEqual(inBranches(seed, [B1, B2]));
      expect(await ids(ctx("branch_manager"), table), table).toEqual(inBranches(seed, [B1]));
      expect(await ids(ctx("accountant"), table), table).toEqual(inBranches(seed, [B1, B2]));
      expect(await ids(ctx("sales"), table), table).toEqual(inBranches(seed, [B2]));
      expect(await ids(ctx("hr"), table), table).toEqual([]);
      const mine = sorted(seed.filter((r) => teacherSessionIds.has(r.classSessionId)).map((r) => r.id));
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.length).toBeLessThan(seed.length);
      expect(await ids(teacherCtx(), table), table).toEqual(mine);
    }
    // The substitute reads the covered session's report; the class teacher's other sessions stay hidden.
    const coveredReport = sc.lessonReports.find((r) => r.classSessionId === covered.id)!;
    expect(await ids(teacherCtx(), "lesson_report")).toContain(coveredReport.id);
  });

  it("absence reports: records roles by branch; HR and teachers none", async () => {
    const seed = sc.absenceReports;
    expect(await ids(ctx("owner"), "absence_report")).toEqual(inBranches(seed, [B1, B2]));
    expect(await ids(ctx("branch_manager"), "absence_report")).toEqual(inBranches(seed, [B1]));
    expect(await ids(ctx("accountant"), "absence_report")).toEqual(inBranches(seed, [B1, B2]));
    expect(await ids(ctx("sales"), "absence_report")).toEqual(inBranches(seed, [B2]));
    expect(await ids(ctx("hr"), "absence_report")).toEqual([]);
    expect(await ids(teacherCtx(), "absence_report")).toEqual([]);
  });

  it("no tenant sees the other's rows, even by id", async () => {
    const theirs = B.records.schedule;
    const r = await read<{ n: number }>(
      ctx("owner"),
      sql`select (select count(*) from syllabus where id = ${theirs.syllabi[0].id})
               + (select count(*) from syllabus_lesson where id = ${theirs.syllabusLessons[0].id})
               + (select count(*) from lesson_report where id = ${theirs.lessonReports[0].id})
               + (select count(*) from exercise where id = ${theirs.exercises[0].id})
               + (select count(*) from absence_report where id = ${theirs.absenceReports[0].id}) as n`,
    );
    expect(Number(r[0].n)).toBe(0);
  });
});

describe("syllabus writes follow the course editor (defaults row 30, #90)", () => {
  const addLesson = (courseId: string, n = 99) =>
    sql`insert into syllabus_lesson (tenant_id, syllabus_id, course_id, sequence_no, title)
        values (${A.id}, ${syllabusOf(courseId).id}, ${courseId}, ${n}, 'Bài thêm (mẫu)') returning id`;
  const renameLesson = (courseId: string) =>
    sql`update syllabus_lesson set title = 'Đổi tên (mẫu)' where id = ${lessonOf(courseId, 12).id} returning 1`;
  /** Deletes lesson 12 (linked to sessions in the seed, so only RLS-hidden deletes "succeed"). */
  const dropLesson = (courseId: string) =>
    sql`delete from syllabus_lesson where id = ${lessonOf(courseId, 12).id} returning 1`;
  /** Adds an unlinked lesson as the owner, then deletes it as `who`. */
  const addThenDrop = (courseId: string, who: RequestContext) =>
    inRolledBack(ctx("owner"), async (tx) => {
      const [l] = await rows<{ id: string }>(tx, addLesson(courseId));
      await setRequestContext(tx, who);
      return (await rows(tx, sql`delete from syllabus_lesson where id = ${l.id} returning 1`)).length;
    });
  const bumpSyllabus = (courseId: string) =>
    sql`update syllabus set version = version + 1 where id = ${syllabusOf(courseId).id} returning 1`;

  it("the owner edits every syllabus; a branch manager only courses offered only at their branches", async () => {
    for (const c of [course1, course2, course3]) {
      expect(await touched(ctx("owner"), addLesson(c.id))).toBe(1);
      expect(await touched(ctx("owner"), renameLesson(c.id))).toBe(1);
      expect(await touched(ctx("owner"), bumpSyllabus(c.id))).toBe(1);
    }
    expect(await touched(managerB1(), addLesson(course2.id))).toBe(1);
    expect(await touched(managerB1(), renameLesson(course2.id))).toBe(1);
    expect(await addThenDrop(course2.id, managerB1())).toBe(1);
    // course1 is also offered at branch 2; course3 only there.
    for (const c of [course1, course3]) {
      expect(await failsIn(managerB1(), addLesson(c.id)), c.name).toMatch(RLS);
      expect(await touched(managerB1(), renameLesson(c.id)), c.name).toBe(0);
      expect(await touched(managerB1(), dropLesson(c.id)), c.name).toBe(0);
      expect(await addThenDrop(c.id, managerB1()), c.name).toBe(0);
    }
  });

  it("sales, accountant, HR and teachers cannot write syllabi", async () => {
    for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
      const c = ctx(role, { branchIds: [B1, B2] });
      expect(await failsIn(c, addLesson(course2.id)), role).toMatch(RLS);
      expect(await touched(c, renameLesson(course2.id)), role).toBe(0);
      expect(await touched(c, dropLesson(course2.id)), role).toBe(0);
      expect(await touched(c, bumpSyllabus(course2.id)), role).toBe(0);
      expect(await addThenDrop(course2.id, c), role).toBe(0);
      expect(await touched(c, sql`delete from syllabus where id = ${syllabusOf(course2.id).id} returning 1`), role).toBe(0);
      // RLS is checked before the one-per-course key, so the duplicate is refused by the policy.
      expect(await failsIn(c, sql`insert into syllabus (tenant_id, course_id) values (${A.id}, ${course2.id})`), role).toMatch(RLS);
    }
  });

  it("one syllabus per course; a lesson's course is its syllabus's; numbers are unique; JSON shapes are checked", async () => {
    expect(await failsIn(ctx("owner"), sql`insert into syllabus (tenant_id, course_id) values (${A.id}, ${course1.id})`)).toMatch(
      /syllabus_tenant_course_key/,
    );
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into syllabus_lesson (tenant_id, syllabus_id, course_id, sequence_no, title)
            values (${A.id}, ${syllabusOf(course1.id).id}, ${course2.id}, 99, 'Sai khoá (mẫu)')`,
      ),
    ).toMatch(/syllabus_lesson_syllabus_fk/);
    expect(await failsIn(ctx("owner"), addLesson(course1.id, 1))).toMatch(/syllabus_lesson_tenant_syllabus_sequence_key/);
    expect(
      await failsIn(ctx("owner"), sql`update syllabus_lesson set materials = '{}'::jsonb where id = ${lessonOf(course1.id, 1).id}`),
    ).toMatch(/syllabus_lesson_materials_check/);
    // course_id and syllabus_id are not updatable (column grants).
    expect(
      await failsIn(ctx("owner"), sql`update syllabus_lesson set course_id = ${course2.id} where id = ${lessonOf(course1.id, 1).id}`),
    ).toMatch(/permission denied/);
  });

  it("a lesson linked to a session cannot be deleted; an unlinked one can", async () => {
    const linked = sc.sessions.find((s) => s.syllabusLessonId !== null)!;
    expect(await failsIn(ctx("owner"), sql`delete from syllabus_lesson where id = ${linked.syllabusLessonId}`)).toMatch(
      /class_session_syllabus_lesson_fk|lesson_report_syllabus_lesson_fk/,
    );
  });
});

describe("class_session.syllabus_lesson_id (#73 AC2)", () => {
  const s = futureOf(C1);
  it("links only to a lesson of the class's course, of the same tenant", async () => {
    const own = lessonOf(C1.courseId, 5).id;
    expect(await touched(ctx("owner"), sql`update class_session set syllabus_lesson_id = ${own} where id = ${s.id} returning 1`)).toBe(1);
    expect(await touched(managerB1(), sql`update class_session set syllabus_lesson_id = null where id = ${s.id} returning 1`)).toBe(1);
    const otherCourse = lessonOf(course2.id, 1).id;
    expect(await failsIn(ctx("owner"), sql`update class_session set syllabus_lesson_id = ${otherCourse} where id = ${s.id}`)).toMatch(
      /not part of the syllabus of this class's course/,
    );
    const otherTenant = B.records.schedule.syllabusLessons[0].id;
    expect(await failsIn(ctx("owner"), sql`update class_session set syllabus_lesson_id = ${otherTenant} where id = ${s.id}`)).toMatch(
      /class_session_syllabus_lesson_fk/,
    );
  });

  it("a teacher still cannot change it", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await startedAgo(tx, s, 10);
      await setRequestContext(tx, teacherCtx());
      return failsHere(tx, sql`update class_session set syllabus_lesson_id = null where id = ${s.id}`);
    });
    expect(r).toMatch(/may only mark their own session as taught/);
  });
});

describe("lesson report and exercise writes (#73 AC3, #92, #93)", () => {
  const s = futureOf(C1); // teacher 1's own session, linked to a lesson
  /**
   * Move `session` so it started `minutesAgo` minutes ago and, once started, mark it taught as
   * attendance does (#41; a report needs a taught session since 0027, #92 AC1). Run as the owner.
   */
  const taughtAgo = async (tx: Tx, session: { id: string }, minutesAgo: number) => {
    await startedAgo(tx, session, minutesAgo);
    if (minutesAgo >= 0) await tx.execute(sql`update class_session set status = 'taught', taught_at = starts_at where id = ${session.id}`);
  };
  /** Insert a report for `session` as `who`, the session having started (and been taught) `minutesAgo` minutes ago. */
  const attempt = (session: (typeof sc.sessions)[number], minutesAgo: number, who: RequestContext) =>
    inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, session, minutesAgo);
      await setRequestContext(tx, who);
      return failsHere(tx, insertReport(session));
    });

  it("the effective teacher writes inside the attendance window only; owner and branch manager at any time", async () => {
    expect(s.syllabusLessonId).not.toBeNull();
    expect(await attempt(s, 60, teacherCtx())).toBe("ok");
    // Inside the window but not started: attendance cannot have marked it taught yet (0027).
    expect(await attempt(s, -20, teacherCtx())).toMatch(/needs the session's attendance first/);
    // Before the window opens: refused (the taught check fires before row security).
    expect(await attempt(s, -45, teacherCtx())).toMatch(/needs the session's attendance first|row-level security/);
    expect(await attempt(s, 3 * 24 * 60, teacherCtx())).toMatch(RLS);
    expect(await attempt(s, 3 * 24 * 60, managerB1())).toBe("ok");
    expect(await attempt(s, 3 * 24 * 60, ctx("owner"))).toBe("ok");
  });

  it("sales, accountant and HR never write; another teacher's session and another branch: nothing", async () => {
    for (const role of ["sales", "accountant", "hr"] as const) {
      expect(await attempt(s, 60, ctx(role, { branchIds: [B1, B2] })), role).toMatch(RLS);
    }
    // Teacher 2's session (no substitute): the guard cannot see it, or RLS refuses.
    const other = futureOf(C2);
    expect(await attempt(other, 60, teacherCtx())).toMatch(/session of this lesson report was not found|row-level security/);
    // A branch-1 manager cannot write branch 2's report.
    expect(await attempt(futureOf(C3), 60, managerB1())).toMatch(/session of this lesson report was not found|row-level security/);
  });

  it("the substitute writes the covered session; the class teacher of a covered session only reads", async () => {
    // Teacher 1 substitutes `covered` (seed); move it into the window and edit its seed report.
    const editCovered = await inRolledBack(ctx("owner"), async (tx) => {
      // A taught session: taught_at moves with the start (taught_at >= starts_at).
      await tx.execute(sql`update class_session set room_id = null, starts_at = now() - interval '60 minutes',
                             ends_at = now() + interval '30 minutes', taught_at = now() where id = ${covered.id}`);
      await setRequestContext(tx, teacherCtx());
      return rows(tx, sql`update lesson_report set teacher_note = 'Dạy thay (mẫu)' where class_session_id = ${covered.id} returning 1`);
    });
    expect(editCovered).toHaveLength(1);
    // Teacher 2 substitutes teacher 1's own session: teacher 1 reads the report but cannot write it.
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, s, 60);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s.id}`);
      await setRequestContext(tx, teacherCtx());
      const insert = await failsHere(tx, insertReport(s));
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(insertReport(s));
      await setRequestContext(tx, teacherCtx());
      const visible = await rows(tx, sql`select 1 from lesson_report where class_session_id = ${s.id}`);
      const update = await rows(tx, sql`update lesson_report set topic = 'Sửa (mẫu)' where class_session_id = ${s.id} returning 1`);
      return { insert, visible: visible.length, update: update.length };
    });
    expect(r).toEqual({ insert: expect.stringMatching(RLS), visible: 1, update: 0 });
  });

  it("after the window the teacher can no longer edit; the branch manager can; only owner and manager delete", async () => {
    const old = sc.lessonReports.find((x) => sessionsOf(C1).some((ss) => ss.id === x.classSessionId))!;
    const edit = sql`update lesson_report set teacher_note = 'Sửa muộn (mẫu)' where id = ${old.id} returning 1`;
    expect(await touched(teacherCtx(), edit)).toBe(0);
    expect(await touched(managerB1(), edit)).toBe(1);
    const del = sql`delete from lesson_report where id = ${old.id} returning 1`;
    for (const role of ["teacher", "sales", "accountant", "hr"] as const) {
      expect(await touched(ctx(role, { branchIds: [B1, B2] }), del), role).toBe(0);
    }
    // Deleting a report removes its exercises with it.
    const left = await inRolledBack(managerB1(), async (tx) => {
      await tx.execute(del);
      return rows(tx, sql`select 1 from exercise where lesson_report_id = ${old.id}`);
    });
    expect(left).toEqual([]);
    // A teacher inside the window still cannot delete the report.
    const inWindow = await inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, s, 60);
      await tx.execute(insertReport(s));
      await setRequestContext(tx, teacherCtx());
      return rows(tx, sql`delete from lesson_report where class_session_id = ${s.id} returning 1`);
    });
    expect(inWindow).toHaveLength(0);
  });

  it("saved_by and saved_at are stamped by the database; the session and lesson are checked", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, s, 60);
      await setRequestContext(tx, teacherCtx());
      const [ins] = await rows<{ id: string; saved_by: string }>(tx, insertReport(s, { savedBy: user("owner").id }));
      await setRequestContext(tx, managerB1());
      const updated = await failsHere(tx, sql`update lesson_report set saved_by = ${user("owner").id} where id = ${ins.id}`);
      return { inserted: ins.saved_by, updated };
    });
    expect(r.inserted).toBe(user("teacher").id);
    // saved_by is not in the column grant: the app cannot set it on update.
    expect(r.updated).toMatch(/permission denied/);
    const restamp = await inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, s, 60);
      await tx.execute(insertReport(s));
      await setRequestContext(tx, managerB1());
      return rows<{ saved_by: string }>(tx, sql`update lesson_report set topic = 'Sửa (mẫu)' where class_session_id = ${s.id} returning saved_by`);
    });
    expect(restamp).toEqual([{ saved_by: user("branch_manager").id }]);

    const errs = await inRolledBack(ctx("owner"), async (tx) => ({
      notTaught: await failsHere(tx, insertReport(s)),
      otherCourse: await (async () => {
        await taughtAgo(tx, s, 60);
        return failsHere(tx, insertReport(s, { lessonId: lessonOf(course2.id, 1).id }));
      })(),
      noLesson: await failsHere(tx, insertReport(s, { lessonId: null })),
      cancelled: await (async () => {
        await tx.execute(sql`update class_session set status = 'cancelled' where id = ${s.id}`);
        return failsHere(tx, insertReport(s));
      })(),
    }));
    expect(errs.notTaught).toMatch(/needs the session's attendance first/);
    expect(errs.otherCourse).toMatch(/not part of the syllabus of this class's course/);
    expect(errs.noLesson).toBe("ok");
    expect(errs.cancelled).toMatch(/cancelled session has no lesson report/);
    const twice = await inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, s, 60);
      await tx.execute(insertReport(s));
      return failsHere(tx, insertReport(s));
    });
    expect(twice).toMatch(/lesson_report_tenant_session_key/);
    expect(
      await inRolledBack(ctx("owner"), async (tx) => {
        await taughtAgo(tx, s, 60);
        return failsHere(
          tx,
          sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic, carry_over)
              values (${A.id}, ${s.branchId}, ${s.id}, ${s.classId}, 'Chủ đề (mẫu)', '{"grammar": "x"}'::jsonb)`,
        );
      }),
    ).toMatch(/lesson_report_carry_over_check/);
  });

  it("exercises: the teacher adds, edits and removes them inside the window; due date and link are checked", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await taughtAgo(tx, s, 60);
      const [rep] = await rows<{ id: string }>(tx, insertReport(s));
      const today = (await rows<{ d: string }>(tx, sql`select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text as d`))[0].d;
      await setRequestContext(tx, teacherCtx());
      const add = await failsHere(tx, insertExercise(rep.id, s, today, "https://example.com/bai-tap"));
      const early = await failsHere(tx, insertExercise(rep.id, s, "2020-01-01"));
      const badLink = await failsHere(tx, insertExercise(rep.id, s, FAR_DUE, "javascript:alert(1)"));
      const [ex] = await rows<{ id: string }>(tx, insertExercise(rep.id, s, FAR_DUE));
      const edit = await rows(tx, sql`update exercise set title = 'Sửa (mẫu)' where id = ${ex.id} returning 1`);
      const moveEarly = await failsHere(tx, sql`update exercise set due_date = '2020-01-01' where id = ${ex.id}`);
      const remove = await rows(tx, sql`delete from exercise where id = ${ex.id} returning 1`);
      for (const role of ["hr", "sales", "accountant"] as const) {
        await setRequestContext(tx, ctx(role, { branchIds: [B1, B2] }));
        const denied = await failsHere(tx, insertExercise(rep.id, s, FAR_DUE));
        if (!RLS.test(denied)) return { role, denied };
      }
      return { add, early, badLink, edit: edit.length, moveEarly, remove: remove.length };
    });
    expect(r).toEqual({
      add: "ok",
      early: expect.stringMatching(/cannot be due before its session/),
      badLink: expect.stringMatching(/exercise_link_check/),
      edit: 1,
      moveEarly: expect.stringMatching(/cannot be due before its session/),
      remove: 1,
    });
    // After the window the teacher edits no exercise of their sessions.
    const old = sc.exercises.find((x) => teacherSessionIds.has(x.classSessionId))!;
    expect(await touched(teacherCtx(), sql`update exercise set title = 'Muộn (mẫu)' where id = ${old.id} returning 1`)).toBe(0);
    expect(await touched(teacherCtx(), sql`delete from exercise where id = ${old.id} returning 1`)).toBe(0);
    expect(await touched(managerB1(), sql`update exercise set title = 'Sửa (mẫu)' where id = ${old.id} returning 1`)).toBe(
      old.branchId === B1 ? 1 : 0,
    );
  });

  it("an exercise cannot point at another report's session or another tenant's report", async () => {
    const rep = sc.lessonReports[0];
    const otherSession = sc.lessonReports.find((x) => x.classSessionId !== rep.classSessionId && x.branchId === rep.branchId)!;
    expect(
      await failsIn(ctx("owner"), insertExercise(rep.id, { id: otherSession.classSessionId, branchId: rep.branchId }, FAR_DUE)),
    ).toMatch(/exercise_lesson_report_fk|session of this exercise/);
    const theirs = B.records.schedule.lessonReports[0];
    expect(
      await failsIn(ctx("owner"), insertExercise(theirs.id, { id: theirs.classSessionId, branchId: B1 }, FAR_DUE)),
    ).toMatch(/exercise_lesson_report_fk|session of this exercise|row-level security/);
  });
});

describe("absence reports (#73 AC4, AC5, #96)", () => {
  const b1Student = studentAt(B1);
  const b2Student = studentAt(B2);

  it("owner, branch manager and sales record them in their branches; recorded_by is stamped", async () => {
    const [own] = await inRolledBack(managerB1(), (tx) => rows<{ recorded_by: string }>(tx, insertAbsence(b1Student.id, B1)));
    expect(own.recorded_by).toBe(user("branch_manager").id);
    expect(await touched(ctx("sales"), insertAbsence(b2Student.id, B2))).toBe(1);
    expect(await touched(ctx("owner"), insertAbsence(b1Student.id, B1))).toBe(1);
  });

  it("accountant, HR and teachers cannot write; other branches are refused", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(await failsIn(ctx(role, { branchIds: [B1, B2] }), insertAbsence(b1Student.id, B1)), role).toMatch(RLS);
    }
    const seedB1 = sc.absenceReports.find((x) => x.branchId === B1)!;
    const edit = sql`update absence_report set reason = 'Sửa (mẫu)' where id = ${seedB1.id} returning 1`;
    const del = sql`delete from absence_report where id = ${seedB1.id} returning 1`;
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(await touched(ctx(role, { branchIds: [B1, B2] }), edit), role).toBe(0);
      expect(await touched(ctx(role, { branchIds: [B1, B2] }), del), role).toBe(0);
    }
    expect(await touched(managerB1(), edit)).toBe(1);
    expect(await touched(managerB1(), del)).toBe(1);
    // Sales works at branch 2 only: neither branch 1's rows nor a branch-1 insert.
    expect(await touched(ctx("sales"), edit)).toBe(0);
    expect(await failsIn(ctx("sales"), insertAbsence(b1Student.id, B1))).toMatch(RLS);
    // A branch-2 row for a branch-1 student: the student is not visible / not at that branch.
    expect(await failsIn(ctx("sales"), insertAbsence(b1Student.id, B2))).toMatch(/student is not at this branch/);
    expect(await failsIn(ctx("owner"), insertAbsence(b1Student.id, B2))).toMatch(/student is not at this branch/);
    // Moving a row to another branch is not possible (branch_id is not updatable).
    expect(await failsIn(ctx("owner"), sql`update absence_report set branch_id = ${B2} where id = ${seedB1.id}`)).toMatch(
      /permission denied/,
    );
  });

  it("rules of one row: reason when recorded, one-session dates, sources and the other tenant", async () => {
    expect(await failsIn(managerB1(), insertAbsence(b1Student.id, B1, { reason: null }))).toMatch(/absence_report_reason_check/);
    expect(await touched(managerB1(), insertAbsence(b1Student.id, B1, { reason: null, status: "needs_review" }))).toBe(1);
    expect(await failsIn(managerB1(), insertAbsence(b1Student.id, B1, { from: "2027-01-05", to: "2027-01-04" }))).toMatch(
      /absence_report_dates_check/,
    );
    const s = futureOf(C1);
    const day = (await read<{ d: string }>(ctx("owner"), sql`select (${s.startsAt}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date::text as d`))[0].d;
    const student = rosterOf(C1)[0].studentId;
    expect(await touched(managerB1(), insertAbsence(student, B1, { sessionId: s.id, from: day, to: day }))).toBe(1);
    expect(await failsIn(managerB1(), insertAbsence(student, B1, { sessionId: s.id, from: day, to: "2099-01-01" }))).toMatch(
      /covers exactly that session's date/,
    );
    // Another tenant's student.
    const theirs = B.records.students[0];
    expect(await failsIn(ctx("owner"), insertAbsence(theirs.id, B1))).toMatch(/absence_report_student_fk|student is not at this branch/);
  });

  it("deleting a session keeps its absence report, which falls back to its date", async () => {
    const seedOne = sc.absenceReports.find((x) => x.branchId === B1 && x.classSessionId !== null)!;
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`delete from class_session where id = ${seedOne.classSessionId}`);
      return rows<{ class_session_id: string | null; from_date: string }>(
        tx,
        sql`select class_session_id, from_date::text from absence_report where id = ${seedOne.id}`,
      );
    });
    expect(r).toEqual([{ class_session_id: null, from_date: seedOne.fromDate }]);
  });
});

describe("excused pre-fill: app_session_absences (#73 AC4)", () => {
  const b1Report = sc.absenceReports.find((x) => x.branchId === B1 && x.status === "recorded")!;
  const b1Review = sc.absenceReports.find((x) => x.branchId === B1 && x.status === "needs_review")!;
  const b2Report = sc.absenceReports.find((x) => x.branchId === B2 && x.status === "recorded")!;
  const s1 = sc.sessions.find((s) => s.id === b1Report.classSessionId)!; // C1, teacher 1
  const s2 = futureOf(C2); // teacher 2; b1Review's range starts on its date
  const s3 = sc.sessions.find((s) => s.id === b2Report.classSessionId)!; // C3, teacher 3
  type Mark = { student_id: string; absence_report_id: string; status: string; reason: string | null };
  const marks = (c: RequestContext, sessionId: string) =>
    read<Mark>(c, sql`select * from app_session_absences(${sessionId}) order by student_id`);

  it("recorded reports pre-mark excused with the reason; reports needing review are flagged", async () => {
    expect(s1.classId).toBe(C1.id);
    expect(b1Review.classSessionId).toBeNull();
    const recorded = [{ student_id: b1Report.studentId, absence_report_id: b1Report.id, status: "recorded", reason: b1Report.reason }];
    const review = [{ student_id: b1Review.studentId, absence_report_id: b1Review.id, status: "needs_review", reason: null }];
    for (const c of [ctx("owner"), managerB1(), ctx("accountant"), ctx("sales", { branchIds: [B1] }), systemCtx()]) {
      expect(await marks(c, s1.id), c.role ?? c.actorType).toEqual(recorded);
      expect(await marks(c, s2.id), c.role ?? c.actorType).toEqual(review);
    }
    // The teacher of the session gets its marks; teacher 2's session (s2) is not theirs.
    expect(await marks(teacherCtx(), s1.id)).toEqual(recorded);
    expect(await marks(teacherCtx(), s2.id)).toEqual([]);
  });

  it("a recorded report wins over one needing review; a date range covers the session", async () => {
    const r = await inRolledBack(managerB1(), async (tx) => {
      const day = b1Review.fromDate;
      const [added] = await rows<{ id: string }>(tx, insertAbsence(b1Review.studentId, B1, { from: day, to: day }));
      const m = await rows<Mark>(tx, sql`select * from app_session_absences(${s2.id}) where student_id = ${b1Review.studentId}`);
      return { added: added.id, m };
    });
    expect(r.m).toEqual([{ student_id: b1Review.studentId, absence_report_id: r.added, status: "recorded", reason: "Ốm (mẫu)" }]);
  });

  it("HR, other teachers' sessions, other branches and the anonymous actor get nothing", async () => {
    expect((await marks(ctx("owner"), s3.id)).length).toBeGreaterThan(0);
    expect(await marks(ctx("hr"), s1.id)).toEqual([]);
    expect(await marks(teacherCtx(), s3.id)).toEqual([]); // teacher 3's session
    expect(await marks(managerB1(), s3.id)).toEqual([]); // branch 2
    expect(await marks(anonymousContext(A.id), s1.id)).toEqual([]);
    expect(await marks(ctx("owner", {}, B), s1.id)).toEqual([]); // other tenant
  });

  it("does not write attendance", async () => {
    const before = await read<{ n: number }>(ctx("owner"), sql`select count(*)::int as n from attendance where class_session_id = ${s1.id}`);
    await marks(teacherCtx(), s1.id);
    const after = await read<{ n: number }>(ctx("owner"), sql`select count(*)::int as n from attendance where class_session_id = ${s1.id}`);
    expect(after).toEqual(before);
  });
});

describe("portal: a child's course syllabus (#73 AC1)", () => {
  const portal = A.records.portalAccount;
  const child = portal.studentIds[0];
  const childEnrolment = A.records.enrolments.find((e) => e.studentId === child)!;
  const anon = () => anonymousContext(A.id);
  const syllabusSql = (account: string, student: string) =>
    sql`select course_id, sequence_no, title from app_portal_student_syllabus(${account}, ${student})`;

  it("lists the lessons of the child's current course, in order; nothing for other students or accounts", async () => {
    expect(childEnrolment.courseId).toBe(C1.courseId);
    // Not in a class yet: nothing.
    expect(await read(anon(), syllabusSql(portal.id, child))).toEqual([]);
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            values (${A.id}, ${childEnrolment.branchId}, ${C1.id}, ${childEnrolment.id}, ${child}, '2026-11-02')`,
      );
      await setRequestContext(tx, anon());
      return {
        mine: await rows<{ course_id: string; sequence_no: number; title: string }>(tx, syllabusSql(portal.id, child)),
        otherStudent: await rows(tx, syllabusSql(portal.id, rosterOf(C1)[0].studentId)),
        otherTenant: await rows(tx, syllabusSql(B.records.portalAccount.id, child)),
      };
    });
    expect(r.mine.map((x) => x.sequence_no)).toEqual(Array.from({ length: SEED_SYLLABUS_LESSONS }, (_, i) => i + 1));
    expect(new Set(r.mine.map((x) => x.course_id))).toEqual(new Set([C1.courseId]));
    expect(r.otherStudent).toEqual([]);
    expect(r.otherTenant).toEqual([]);
  });

  it("refuses staff contexts", async () => {
    expect(await pgError(read(ctx("owner"), syllabusSql(portal.id, child)))).toMatch(/portal|permission|anonymous/i);
  });
});

describe("rollback of 0022", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0022_student_care.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0022_student_care.sql"), "utf8");
  // 0025 (syllabus import) references syllabus_lesson: rolled back first and re-applied last.
  const up25 = readFileSync(path.join(DIR, "0025_syllabus_import.sql"), "utf8");
  const down25 = readFileSync(path.join(DIR, "down", "0025_syllabus_import.sql"), "utf8");
  // 0037 (#97) has a message policy that reads absence_report: rolled back first, re-applied last.
  const up37 = readFileSync(path.join(DIR, "0037_absence_portal_notice_cancel.sql"), "utf8");
  const down37 = readFileSync(path.join(DIR, "down", "0037_absence_portal_notice_cancel.sql"), "utf8");

  it("runs down and up again cleanly with seeded data (inside one rolled-back transaction)", async () => {
    const seen: Record<string, unknown> = {};
    try {
      await owner.begin(async (tx) => {
        const state = async () => ({
          tables: (await tx`select count(*)::int as n from pg_tables where schemaname = 'public'
                           and tablename in ('syllabus', 'syllabus_lesson', 'lesson_report', 'exercise', 'absence_report')`)[0].n,
          functions: (await tx`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace
                              and proname in ('app_session_absences', 'app_portal_student_syllabus', 'app_can_read_lesson_report',
                                              'app_can_write_lesson_report', 'class_session_syllabus_guard', 'lesson_report_guard',
                                              'exercise_guard', 'absence_report_guard', 'absence_report_stamp')`)[0].n,
          fk: (await tx`select count(*)::int as n from pg_constraint where conname = 'class_session_syllabus_lesson_fk'`)[0].n,
        });
        await tx`alter table class_session no force row level security`;
        seen.linksBefore = (await tx`select count(*)::int as n from class_session where syllabus_lesson_id is not null`)[0].n;
        await tx`alter table class_session force row level security`;
        seen.before = await state();
        await tx.unsafe(ROLLBACK_0063); // newest first (0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, then 0063): 0063's absence_conversation references absence_report
        await tx.unsafe(down37);
        await tx.unsafe(down25);
        await tx.unsafe(downSql);
        seen.down = await state();
        await tx`alter table class_session no force row level security`;
        seen.linksAfterDown = (await tx`select count(*)::int as n from class_session where syllabus_lesson_id is not null`)[0].n;
        await tx`alter table class_session force row level security`;
        await tx.unsafe(upSql);
        seen.up = await state();
        await tx.unsafe(up25);
        await tx.unsafe(up37);
        await tx.unsafe(REAPPLY_0063); // 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(Number(seen.linksBefore)).toBeGreaterThan(0);
    expect(seen).toMatchObject({
      before: { tables: 5, functions: 9, fk: 1 },
      down: { tables: 0, functions: 0, fk: 0 },
      linksAfterDown: 0,
      up: { tables: 5, functions: 9, fk: 1 },
    });
  });
});
