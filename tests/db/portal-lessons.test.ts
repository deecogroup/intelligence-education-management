// Migration 0031_portal_lessons (issue #95): the portal's lesson list, lesson detail and syllabus
// progress, through app_portal_student_lessons / app_portal_student_lesson /
// app_portal_student_syllabus_progress, called as the APP role in the anonymous context of a
// portal request. Covers: another family's student and session (no rows), a student account
// sees only itself, an absent student still sees the report with their status, attendance notes
// and saved_by never leave, roster dates (joined_on / left_on), keyset paging, done / next /
// upcoming marks for two classes of the same course, staff contexts refused, the app role's
// anonymous context still reads no row directly, and the rollback. Every fixture is written as
// the seed owner inside a rolled-back transaction (no audit rows are written).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const ownerCtx = (t = A): UserContext => {
  const u = t.users.find((x) => x.role === "owner")!;
  return { tenantId: t.id, userId: u.id, role: "owner", branchIds: t.branches.map((b) => b.id) };
};
const anon = (t = A) => anonymousContext(t.id);
/** Offered at both branches, with a seeded syllabus. */
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const lessons = sc.syllabusLessons.filter((l) => l.courseId === COURSE.id).sort((x, y) => x.sequenceNo - y.sequenceNo);
const lessonId = (n: number) => lessons.find((l) => l.sequenceNo === n)!.id;
const NOTE = "Ghi chú nội bộ chỉ cho nhân viên (mẫu)";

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

type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>, c: RequestContext = ownerCtx()): Promise<void> {
  try {
    await withTenant(
      c,
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
/** The SQLSTATE of one statement inside a transaction that goes on afterwards ("ok" if none). */
async function codeOf(tx: Tx, q: Q): Promise<string> {
  await tx.execute(sql`savepoint s`);
  try {
    await tx.execute(q);
    await tx.execute(sql`release savepoint s`);
    return "ok";
  } catch (e) {
    await tx.execute(sql`rollback to savepoint s`);
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0109${String(++phoneSeq).padStart(6, "0")}`;

type Fixture = {
  guardianAccount: string;
  studentAccount: string;
  /** Child of the guardian, on the roster since 2020-01-01. */
  an: string;
  /** Child of the guardian, on the roster 2020-01-02 only (joined and left that day). */
  binh: string;
  /** Classmate of another family, no account here. */
  cuong: string;
  /** Adult student with their own account. */
  dung: string;
  classId: string;
  /** Second current class of the same course with An in it; no reports. */
  class2Id: string;
  /** Taught 2020-01-01 (L1 full, 2 exercises), 2020-01-02 (L2 partial), 2020-01-03 (L2 full), 2020-01-04 (no report). */
  taught: string[];
  /** Scheduled 2099 sessions of the first class (L3, L4). */
  scheduled: string[];
  /** A taught session with a report, of a class none of the family is in. */
  foreignSession: string;
};

let fixtureNo = 0;
async function fixture(tx: Tx): Promise<Fixture> {
  await setRequestContext(tx, ownerCtx());
  const tag = `PL-${++fixtureNo}-${randomUUID().slice(0, 6)}`;
  const mkClass = async (suffix: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
            values (${A.id}, ${B1}, ${COURSE.id}, ${`${tag}-${suffix}`}, ${`Lớp ${tag}-${suffix} (Mẫu)`}, '2020-01-01', 12, 'open')
            returning id`,
      )
    ).id;
  const classId = await mkClass("1");
  const class2Id = await mkClass("2");
  const foreignClass = await mkClass("3");

  const student = async (name: string, adultPhone?: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${A.id}, ${B1}, ${`PL-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name},
                    ${adultPhone ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`},
                    ${adultPhone ?? null}, ${adultPhone ? true : false}) returning id`,
      )
    ).id;
  const roster = new Map<string, string>(); // `${class}:${student}` -> class_enrolment id
  const join = async (cls: string, s: string, joined: string, left: string | null = null) => {
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s}, ${COURSE.id}, ${joined}::date) returning id`,
    );
    const ce = await one<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${cls}, ${e.id}, ${s}, ${joined}::date, ${left}::date) returning id`,
    );
    roster.set(`${cls}:${s}`, ce.id);
  };
  const an = await student("Nguyễn Văn An (Mẫu)");
  const binh = await student("Nguyễn Thị Bình (Mẫu)");
  const cuong = await student("Lê Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Phạm Học Viên Dũng (Mẫu)", dungPhone);
  await join(classId, an, "2020-01-01");
  await join(classId, binh, "2020-01-02", "2020-01-02");
  await join(classId, cuong, "2020-01-01");
  await join(classId, dung, "2020-01-01");
  await join(class2Id, an, "2020-01-01");
  await join(foreignClass, cuong, "2020-01-01");

  const guardianPhone = newPhone();
  const guardian = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Bài Học (Mẫu)', ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
                         values (${A.id}, ${s}, ${guardian.id}, 'mother')`);
  }
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian.id}, ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${dung}, ${dungPhone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${dung})`);

  const session = async (cls: string, seq: number, at: string, status: string, lesson: number | null) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, syllabus_lesson_id, status)
            values (${A.id}, ${B1}, ${cls}, ${seq}, ${at}::timestamptz, ${at}::timestamptz + interval '90 minutes',
                    ${lesson ? lessonId(lesson) : null}, ${status}) returning id`,
      )
    ).id;
  const report = async (cls: string, sessionId: string, lesson: number | null, coverage: "full" | "partial", topic: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, syllabus_lesson_id, coverage, topic,
                                       covered_content, carry_over, materials, teacher_note)
            values (${A.id}, ${B1}, ${sessionId}, ${cls}, ${lesson ? lessonId(lesson) : null}, ${coverage}, ${topic},
                    '{"vocabulary": "màu sắc (mẫu)"}'::jsonb,
                    ${coverage === "partial" ? sql`'{"grammar": "Thì hiện tại (mẫu)"}'::jsonb` : null},
                    '[{"label": "Tài liệu (mẫu)", "url": "https://example.com/tai-lieu"}]'::jsonb,
                    'Cả lớp học tốt (mẫu)') returning id`,
      )
    ).id;
  const attend = async (cls: string, sessionId: string, s: string, status: string) =>
    tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
                   values (${A.id}, ${B1}, ${sessionId}, ${cls}, ${roster.get(`${cls}:${s}`)!}, ${s}, ${status}, ${NOTE})`);

  // 03:00Z is 10:00 in Ho Chi Minh City: the local date equals the UTC date.
  const taught = [
    await session(classId, 1, "2020-01-01 03:00Z", "taught", 1),
    await session(classId, 2, "2020-01-02 03:00Z", "taught", 2),
    await session(classId, 3, "2020-01-03 03:00Z", "taught", 2),
    await session(classId, 4, "2020-01-04 03:00Z", "taught", 3),
  ];
  const scheduled = [
    await session(classId, 5, "2099-01-01 03:00Z", "scheduled", 4),
    await session(classId, 6, "2099-01-02 03:00Z", "scheduled", 5),
  ];
  const r0 = await report(classId, taught[0], 1, "full", "Bài 1 (mẫu)");
  await report(classId, taught[1], 2, "partial", "Bài 2 phần đầu (mẫu)");
  await report(classId, taught[2], 2, "full", "Bài 2 phần cuối (mẫu)");
  // taught[3]: attendance saved, report not yet written: not in the list.
  await tx.execute(sql`insert into exercise (tenant_id, branch_id, lesson_report_id, class_session_id, sort_order, title, instructions, link, due_date)
      values (${A.id}, ${B1}, ${r0}, ${taught[0]}, 2, 'Bài tập hai (mẫu)', null, null, '2020-01-05'),
             (${A.id}, ${B1}, ${r0}, ${taught[0]}, 1, 'Bài tập một (mẫu)', 'Làm trang 3 (mẫu)', 'https://example.com/bt1', '2020-01-03')`);
  await attend(classId, taught[0], an, "present");
  await attend(classId, taught[0], cuong, "late");
  await attend(classId, taught[1], an, "absent");
  await attend(classId, taught[1], binh, "excused");
  await attend(classId, taught[3], an, "present");
  // Class 2: nothing taught yet, its first session is linked to lesson 1.
  await session(class2Id, 1, "2099-03-01 03:00Z", "scheduled", 1);
  await session(class2Id, 2, "2099-03-02 03:00Z", "scheduled", 2);
  const foreignSession = await session(foreignClass, 1, "2020-01-01 06:00Z", "taught", 1);
  await report(foreignClass, foreignSession, 1, "full", "Bài lớp khác (mẫu)");

  await setRequestContext(tx, anon());
  return { guardianAccount: ga.id, studentAccount: sa.id, an, binh, cuong, dung, classId, class2Id, taught, scheduled, foreignSession };
}

type ListRow = {
  class_session_id: string;
  class_id: string;
  class_code: string;
  class_name: string;
  starts_at: string;
  ends_at: string;
  session_day: string;
  topic: string;
  coverage: string;
  exercise_count: number;
  attendance_status: string | null;
};
const list = (tx: Tx, account: string, student: string, limit = 20, before: [string, string | null] | null = null) =>
  rows<ListRow>(
    tx,
    sql`select class_session_id, class_id, class_code, class_name, starts_at::text, ends_at::text, session_day::text,
               topic, coverage, exercise_count, attendance_status
          from app_portal_student_lessons(${account}, ${student}, ${before?.[0] ?? null}::timestamptz,
                                          ${before?.[1] ?? null}::uuid, ${limit})`,
  );
const detail = (tx: Tx, account: string, student: string, sessionId: string) =>
  rows<Record<string, unknown>>(
    tx,
    sql`select *, session_day::text as session_day, saved_at::text as saved_at
          from app_portal_student_lesson(${account}, ${student}, ${sessionId})`,
  );
type ProgressRow = { class_id: string; sequence_no: number; syllabus_lesson_id: string; mark: string; done_on: string | null };
const progress = (tx: Tx, account: string, student: string) =>
  rows<ProgressRow>(
    tx,
    sql`select class_id, sequence_no, syllabus_lesson_id, mark, done_on::text
          from app_portal_student_syllabus_progress(${account}, ${student})`,
  );

describe("app_portal_student_lessons (#95 AC1, AC4)", () => {
  it("lists the sessions with a report, newest first, with the child's own attendance and the exercise count", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await list(tx, f.guardianAccount, f.an);
      expect(r.map((x) => x.class_session_id)).toEqual([f.taught[2], f.taught[1], f.taught[0]]);
      expect(r.map((x) => [x.session_day, x.topic, x.coverage, x.exercise_count, x.attendance_status])).toEqual([
        ["2020-01-03", "Bài 2 phần cuối (mẫu)", "full", 0, null],
        // AC4: absent, the report is still listed.
        ["2020-01-02", "Bài 2 phần đầu (mẫu)", "partial", 0, "absent"],
        ["2020-01-01", "Bài 1 (mẫu)", "full", 2, "present"],
      ]);
      expect(r[0].class_id).toBe(f.classId);
      expect(r[0].class_code).toMatch(/^PL-/);
      expect(JSON.stringify(r)).not.toContain(NOTE);
    });
  });

  it("pages by (starts_at, id); limits 1-50", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const p1 = await list(tx, f.guardianAccount, f.an, 2);
      expect(p1.map((x) => x.class_session_id)).toEqual([f.taught[2], f.taught[1]]);
      const last = p1[1];
      const p2 = await list(tx, f.guardianAccount, f.an, 2, [last.starts_at, last.class_session_id]);
      expect(p2.map((x) => x.class_session_id)).toEqual([f.taught[0]]);
      // A start time without an id: strictly earlier.
      const p3 = await list(tx, f.guardianAccount, f.an, 5, [last.starts_at, null]);
      expect(p3.map((x) => x.class_session_id)).toEqual([f.taught[0]]);
      expect(await list(tx, f.guardianAccount, f.an, 0)).toEqual([]);
      expect(await codeOf(tx, sql`select * from app_portal_student_lessons(${f.guardianAccount}, ${f.an}, null, null, 51)`)).toBe("54000");
    });
  });

  it("follows the roster dates: a child sees only the sessions of the days they were in the class", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await list(tx, f.guardianAccount, f.binh);
      expect(r.map((x) => [x.class_session_id, x.attendance_status])).toEqual([[f.taught[1], "excused"]]);
      expect(await detail(tx, f.guardianAccount, f.binh, f.taught[0])).toEqual([]);
      expect(await detail(tx, f.guardianAccount, f.binh, f.taught[2])).toEqual([]);
      expect(await detail(tx, f.guardianAccount, f.binh, f.taught[1])).toHaveLength(1);
    });
  });

  it("gives nothing for another family's student, another account's student, or another tenant", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      for (const s of [f.cuong, f.dung, B.records.portalAccount.studentIds[0], randomUUID()]) {
        expect(await list(tx, f.guardianAccount, s)).toEqual([]);
        expect(await detail(tx, f.guardianAccount, s, f.taught[0])).toEqual([]);
        expect(await progress(tx, f.guardianAccount, s)).toEqual([]);
      }
      // Another center's account asked here.
      expect(await list(tx, B.records.portalAccount.id, B.records.portalAccount.studentIds[0])).toEqual([]);
    });
  });

  it("a student account sees only itself", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const self = await list(tx, f.studentAccount, f.dung);
      expect(self.map((x) => [x.class_session_id, x.attendance_status])).toEqual([
        [f.taught[2], null],
        [f.taught[1], null],
        [f.taught[0], null],
      ]);
      for (const s of [f.an, f.binh, f.cuong]) {
        expect(await list(tx, f.studentAccount, s)).toEqual([]);
        expect(await detail(tx, f.studentAccount, s, f.taught[0])).toEqual([]);
        expect(await progress(tx, f.studentAccount, s)).toEqual([]);
      }
    });
  });
});

describe("app_portal_student_lesson (#95 AC2, AC4, AC5)", () => {
  it("returns the report, the lesson, the child's status and the exercises in order; no notes, no saved_by", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const [d] = await detail(tx, f.guardianAccount, f.an, f.taught[0]);
      expect(Object.keys(d).sort()).toEqual(
        [
          "ai_assisted", "attendance_status", "carry_over", "class_code", "class_id", "class_name", "class_session_id", "course_name",
          "coverage", "covered_content", "ends_at", "exercises", "lesson_sequence_no", "lesson_title", "materials",
          "saved_at", "session_day", "starts_at", "syllabus_lesson_id", "teacher_note", "topic",
        ].sort(),
      );
      expect(d).toMatchObject({
        class_session_id: f.taught[0],
        class_id: f.classId,
        course_name: COURSE.name,
        session_day: "2020-01-01",
        topic: "Bài 1 (mẫu)",
        coverage: "full",
        covered_content: { vocabulary: "màu sắc (mẫu)" },
        carry_over: null,
        materials: [{ label: "Tài liệu (mẫu)", url: "https://example.com/tai-lieu" }],
        teacher_note: "Cả lớp học tốt (mẫu)",
        ai_assisted: false,
        syllabus_lesson_id: lessonId(1),
        lesson_sequence_no: 1,
        lesson_title: lessons[0].title,
        attendance_status: "present",
      });
      expect(d.exercises).toEqual([
        { exercise_id: expect.any(String), sort_order: 1, title: "Bài tập một (mẫu)", instructions: "Làm trang 3 (mẫu)", link: "https://example.com/bt1", due_date: "2020-01-03" },
        { exercise_id: expect.any(String), sort_order: 2, title: "Bài tập hai (mẫu)", instructions: null, link: null, due_date: "2020-01-05" },
      ]);
      expect(JSON.stringify(d)).not.toContain(NOTE);

      // AC4: absent child, partial report with its carry-over, no exercises.
      const [p] = await detail(tx, f.guardianAccount, f.an, f.taught[1]);
      expect(p).toMatchObject({ attendance_status: "absent", coverage: "partial", carry_over: { grammar: "Thì hiện tại (mẫu)" }, exercises: [] });
      expect(JSON.stringify(p)).not.toContain(NOTE);
    });
  });

  it("says that AI helped with the note, to a parent's and a student's account alike, for that report only (#699)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update lesson_report set ai_assisted = true where tenant_id = ${A.id} and class_session_id = ${f.taught[1]}`);
      await setRequestContext(tx, anon());
      for (const [account, student] of [[f.guardianAccount, f.an], [f.studentAccount, f.dung]]) {
        expect((await detail(tx, account, student, f.taught[1]))[0]).toMatchObject({ ai_assisted: true });
        expect((await detail(tx, account, student, f.taught[0]))[0]).toMatchObject({ ai_assisted: false });
      }
    });
  });

  it("is empty for another family's session, a session without a report and an unknown id", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      for (const s of [f.foreignSession, f.taught[3], f.scheduled[0], randomUUID()]) {
        expect(await detail(tx, f.guardianAccount, f.an, s)).toEqual([]);
      }
    });
  });
});

describe("app_portal_student_syllabus_progress (#95 AC3)", () => {
  it("marks done (fully covered), next (lesson of the next untaught session) and upcoming, per class", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await progress(tx, f.guardianAccount, f.an);
      const of = (cls: string) => r.filter((x) => x.class_id === cls);
      // Class 1 (started first by name order: both start 2020-01-01, "-1" before "-2").
      expect(r.slice(0, lessons.length).every((x) => x.class_id === f.classId)).toBe(true);
      const c1 = of(f.classId);
      expect(c1.map((x) => x.sequence_no)).toEqual(lessons.map((l) => l.sequenceNo));
      // L1 and L2 fully covered (L2 after a partial); L3 was taught (attendance) without a report: upcoming;
      // L4 is the next scheduled session's lesson.
      expect(c1.slice(0, 4).map((x) => [x.sequence_no, x.mark, x.done_on])).toEqual([
        [1, "done", "2020-01-01"],
        [2, "done", "2020-01-03"],
        [3, "upcoming", null],
        [4, "next", null],
      ]);
      expect(c1.slice(4).every((x) => x.mark === "upcoming")).toBe(true);
      // Class 2 of the same course: its own progress.
      const c2 = of(f.class2Id);
      expect(c2).toHaveLength(lessons.length);
      expect(c2.map((x) => x.mark)).toEqual(lessons.map((l) => (l.sequenceNo === 1 ? "next" : "upcoming")));
      // Binh left the class before today: no current class, no progress.
      expect(await progress(tx, f.guardianAccount, f.binh)).toEqual([]);
    });
  });
});

describe("portal lesson functions: who may call them", () => {
  it("staff contexts get 42501; the app role's anonymous context reads no report, exercise or attendance row", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const counts = await one<{ r: number; e: number; a: number }>(
        tx,
        sql`select (select count(*)::int from lesson_report) as r, (select count(*)::int from exercise) as e,
                   (select count(*)::int from attendance) as a`,
      );
      expect(counts).toEqual({ r: 0, e: 0, a: 0 });
      await setRequestContext(tx, ownerCtx());
      for (const q of [
        sql`select * from app_portal_student_lessons(${f.guardianAccount}, ${f.an}, null, null, 10)`,
        sql`select * from app_portal_student_lesson(${f.guardianAccount}, ${f.an}, ${f.taught[0]})`,
        sql`select * from app_portal_student_syllabus_progress(${f.guardianAccount}, ${f.an})`,
      ]) {
        expect(await codeOf(tx, q)).toBe("42501");
      }
    });
  });
});

describe("rollback of 0031", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0031_portal_lessons.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0031_portal_lessons.sql"), "utf8");
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace
                         and (proname like 'app_portal_student_lesson%' or proname = 'app_portal_student_syllabus_progress')) as fns,
                      (select string_agg(tablename || '.' || policyname || ':' || array_to_string(roles, ','), ' '
                                         order by tablename, policyname)
                         from pg_policies where schemaname = 'public' and tablename in ('lesson_report', 'exercise', 'attendance')
                          and cmd = 'SELECT') as pols`
    )[0] as { fns: number; pols: string };

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: { fns: number; pols: string }[] = [];
    try {
      await owner.begin(async (tx) => {
        seen.push(await state(tx));
        await tx.unsafe(downSql);
        seen.push(await state(tx));
        await tx.unsafe(upSql);
        seen.push(await state(tx));
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(seen.map((s) => s.fns)).toEqual([3, 0, 3]);
    expect(seen[1].pols).toBe("attendance.attendance_select:public exercise.exercise_select:public lesson_report.lesson_report_select:public");
    expect(seen[2]).toEqual(seen[0]);
    expect(seen[0].pols).toContain("lesson_report.lesson_report_portal_read:iem_owner");
  });
});
