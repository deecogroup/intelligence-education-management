// Migration 0027_lesson_report_save (issue #92): a lesson report needs a taught session (AC1),
// the lesson links re-linked by the database when a report's coverage changes (AC3: trigger
// lesson_report_relink, any writer), the pre-fill read app_lesson_report_prefill() (AC1, AC3: the
// previous session's carry-over, also when another teacher taught it), the lock order with a
// syllabus writer, the audit actions lesson_report.saved and lesson_report.corrected, and the
// rollback. Roles: the session's teacher, its substitute, the class teacher of a covered session,
// another teacher, HR, sales, accountant, the branch manager inside and outside the window and
// outside the branch, the owner, another tenant. Runs as the APP role; every fixture is written
// inside a rolled-back transaction (no audit row with the new actions is ever committed, or the
// rollback tests of older migrations would fail).
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { validateAuditMetadata } from "@/lib/audit/metadata";
import { isForbiddenMetadataKey } from "@/lib/audit/sanitize";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;

function ctx(role: StaffRole, over: Partial<UserContext> = {}, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...over,
  };
}
const teacherCtx = () => ctx("teacher"); // the teacher login (teacher 1), branches 1 and 2
const managerB1 = () => ctx("branch_manager"); // branch 1 only
/** Offered at both branches, with a seeded syllabus. */
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
/** The teacher login's profile, and a second teacher of branch 1 without a login. */
const ME = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const OTHER = sc.classes.find((c) => c.code === "GT-B1")!.teacherId; // branch 1, teacher 2
const lessonNo = new Map(sc.syllabusLessons.filter((l) => l.courseId === COURSE.id).map((l) => [l.id, l.sequenceNo]));
const lessonId = (n: number) => sc.syllabusLessons.find((l) => l.courseId === COURSE.id && l.sequenceNo === n)!.id;

let app: { db: Db; close: () => Promise<void> };
let app2: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  app2 = createDb(process.env.DATABASE_URL!, { max: 1 });
  // lock_timeout: the rollback test takes DDL locks; if another connection still holds one, fail with
  // Postgres' "lock timeout" error well before the 20 s test timeout instead of an opaque timeout.
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {}, connection: { lock_timeout: 12_000 } });
});
afterAll(async () => {
  await app?.close();
  await app2?.close();
  await owner?.end({ timeout: 5 });
});

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>, c: RequestContext = ctx("owner"), db?: Db): Promise<void> {
  try {
    await withTenant(
      c,
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      db ?? app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
/** The SQLSTATE of one statement inside a transaction that goes on afterwards ("ok" if none). */
async function codeOf(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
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

type Spec = {
  status: "scheduled" | "cancelled" | "taught";
  /** past: 2020; recent: started 60 minutes ago (inside the teacher's window); future: 2099. */
  when: "past" | "recent" | "future";
  lesson?: number | null;
  teacher?: string;
  substitute?: string | null;
  /** A lesson report written by the owner with this coverage (and a carry-over when partial). */
  coverage?: "full" | "partial";
};
let fixtureNo = 0;
/** A class of COURSE at branch 1 (as the owner), one session per spec in list order by start time. */
async function makeClass(tx: Tx, specs: Spec[]): Promise<{ classId: string; ids: string[] }> {
  await setRequestContext(tx, ctx("owner"));
  const code = `LR-${++fixtureNo}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${COURSE.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${ME.id}, '2020-01-01', 12, 'open') returning id`,
  );
  const ids: string[] = [];
  for (const [i, s] of specs.entries()) {
    const startsAt =
      s.when === "recent"
        ? sql`now() - interval '60 minutes'`
        : sql`(${s.when === "past" ? "2020-01-01" : "2099-01-01"}::date + make_interval(days => ${i}) + time '03:00') at time zone 'UTC'`;
    const [row] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id,
                                     substitute_teacher_id, syllabus_lesson_id, status)
          values (${A.id}, ${B1}, ${c.id}, ${i + 1}, ${startsAt}, ${startsAt} + interval '90 minutes', ${s.teacher ?? ME.id},
                  ${s.substitute ?? null}, ${s.lesson ? lessonId(s.lesson) : null}, ${s.status}) returning id`,
    );
    ids.push(row.id);
  }
  // Reports once every session exists: a partial one re-links the whole class (the trigger).
  for (const [i, s] of specs.entries()) {
    if (s.coverage) await tx.execute(insertReport(c.id, ids[i], s.coverage, s.lesson ? lessonId(s.lesson) : null));
  }
  return { classId: c.id, ids };
}
/** Lesson numbers of the class's sessions in start order (null: no lesson), read as the owner; restores `back`. */
async function links(tx: Tx, classId: string, back?: RequestContext): Promise<(number | null)[]> {
  await setRequestContext(tx, ctx("owner"));
  const r = await rows<{ syllabus_lesson_id: string | null }>(
    tx,
    sql`select syllabus_lesson_id from class_session where class_id = ${classId} order by starts_at, sequence_no, id`,
  );
  if (back) await setRequestContext(tx, back);
  return r.map((x) => (x.syllabus_lesson_id ? lessonNo.get(x.syllabus_lesson_id)! : null));
}
function insertReport(classId: string, sessionId: string, coverage: "full" | "partial", lesson: string | null) {
  return sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, syllabus_lesson_id, coverage, topic, carry_over)
      values (${A.id}, ${B1}, ${sessionId}, ${classId}, ${lesson}, ${coverage}, 'Chủ đề (mẫu)',
              ${coverage === "partial" ? sql`'{"grammar": "Thì hiện tại (mẫu)"}'::jsonb` : null})`;
}
const setCoverage = (sessionId: string, coverage: "full" | "partial") =>
  sql`update lesson_report set coverage = ${coverage},
        carry_over = ${coverage === "partial" ? sql`'{"grammar": "Thì hiện tại (mẫu)"}'::jsonb` : null}
      where class_session_id = ${sessionId} returning 1`;
const settings = (tx: Tx) =>
  rows<{ actor: string; role: string; branches: string; user_id: string }>(
    tx,
    sql`select current_setting('app.actor_type', true) as actor, current_setting('app.role', true) as role,
               current_setting('app.branch_ids', true) as branches, current_setting('app.user_id', true) as user_id`,
  ).then((r) => r[0]);
const expectedSettings = (c: UserContext) => ({ actor: "user", role: c.role, branches: c.branchIds.join(","), user_id: c.userId });

describe("a report needs a taught session (#92 AC1)", () => {
  it("refuses a report on a session not taught yet, for the teacher and the owner alike (23514)", async () => {
    await inRolledBack(async (tx) => {
      const { classId, ids } = await makeClass(tx, [{ status: "scheduled", when: "recent", lesson: 1 }]);
      expect(await codeOf(tx, insertReport(classId, ids[0], "full", lessonId(1)))).toBe("23514");
      await setRequestContext(tx, teacherCtx());
      expect(await codeOf(tx, insertReport(classId, ids[0], "full", lessonId(1)))).toBe("23514");
      // Saving attendance marks it taught (the teacher may, #41); then the report saves.
      await tx.execute(sql`update class_session set status = 'taught' where id = ${ids[0]}`);
      expect(await codeOf(tx, insertReport(classId, ids[0], "full", lessonId(1)))).toBe("ok");
    });
  });
});

describe("re-link after a report (#92 AC3; trigger lesson_report_relink)", () => {
  const plan: Spec[] = [
    { status: "taught", when: "past", lesson: 1, coverage: "full" },
    { status: "taught", when: "recent", lesson: 2 },
    { status: "scheduled", when: "future", lesson: 3 },
    { status: "scheduled", when: "future", lesson: 4 },
    { status: "scheduled", when: "future", lesson: 5 },
  ];

  it("the teacher's partial report repeats the lesson in the next sessions; back to full moves them on; context restored", async () => {
    await inRolledBack(async (tx) => {
      const { classId, ids } = await makeClass(tx, plan);
      await setRequestContext(tx, teacherCtx());
      expect(await codeOf(tx, insertReport(classId, ids[1], "partial", lessonId(2)))).toBe("ok");
      expect(await settings(tx)).toEqual(expectedSettings(teacherCtx()));
      expect(await links(tx, classId, teacherCtx())).toEqual([1, 2, 2, 3, 4]);
      expect(await rows(tx, setCoverage(ids[1], "full"))).toHaveLength(1);
      expect(await settings(tx)).toEqual(expectedSettings(teacherCtx()));
      expect(await links(tx, classId, teacherCtx())).toEqual([1, 2, 3, 4, 5]);
      expect(await rows(tx, setCoverage(ids[1], "partial"))).toHaveLength(1);
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
    });
  });

  it("only coverage changes re-link: a full report or an edit that keeps the coverage leaves the links alone", async () => {
    await inRolledBack(async (tx) => {
      const { classId, ids } = await makeClass(tx, plan);
      // A stale link the planners' re-link would fix: the report saves must not touch it.
      await tx.execute(sql`update class_session set syllabus_lesson_id = ${lessonId(9)} where id = ${ids[3]}`);
      await setRequestContext(tx, teacherCtx());
      expect(await codeOf(tx, insertReport(classId, ids[1], "full", lessonId(2)))).toBe("ok");
      expect(await links(tx, classId, teacherCtx())).toEqual([1, 2, 3, 9, 5]);
      await tx.execute(sql`update lesson_report set teacher_note = 'Ghi chú (mẫu)', coverage = 'full' where class_session_id = ${ids[1]}`);
      expect(await links(tx, classId, teacherCtx())).toEqual([1, 2, 3, 9, 5]);
      expect(await rows(tx, setCoverage(ids[1], "partial"))).toHaveLength(1);
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
    });
  });

  it("the substitute's report re-links the class although the substitute sees only that session", async () => {
    await inRolledBack(async (tx) => {
      const specs = plan.map((s) => ({ ...s, teacher: OTHER }));
      specs[1] = { ...specs[1], substitute: ME.id };
      const { classId, ids } = await makeClass(tx, specs);
      await setRequestContext(tx, teacherCtx());
      expect(await rows(tx, sql`select id from class_session where class_id = ${classId}`)).toEqual([{ id: ids[1] }]);
      expect(await codeOf(tx, insertReport(classId, ids[1], "partial", lessonId(2)))).toBe("ok");
      expect(await settings(tx)).toEqual(expectedSettings(teacherCtx()));
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
    });
  });

  it("the class teacher of a covered session, another teacher, HR, sales and the accountant cannot write; nothing is re-linked", async () => {
    await inRolledBack(async (tx) => {
      const covered = plan.map((s) => ({ ...s }));
      covered[1] = { ...covered[1], substitute: OTHER };
      const { classId, ids } = await makeClass(tx, covered);
      await setRequestContext(tx, teacherCtx());
      expect(await codeOf(tx, insertReport(classId, ids[1], "partial", lessonId(2)))).toBe("42501"); // row security
      expect(await settings(tx)).toEqual(expectedSettings(teacherCtx()));
      expect(await links(tx, classId)).toEqual([1, 2, 3, 4, 5]);
      for (const role of ["hr", "sales", "accountant"] as const) {
        const c = ctx(role, { branchIds: [B1, B2] });
        await setRequestContext(tx, c);
        expect(await codeOf(tx, insertReport(classId, ids[1], "partial", lessonId(2))), role).toBe("42501");
        expect(await settings(tx), role).toEqual(expectedSettings(c));
        expect(await links(tx, classId), role).toEqual([1, 2, 3, 4, 5]);
      }
    });
    await inRolledBack(async (tx) => {
      // Another teacher's class (no substitute): the teacher login does not even see the session.
      const { classId, ids } = await makeClass(tx, plan.map((s) => ({ ...s, teacher: OTHER })));
      await setRequestContext(tx, teacherCtx());
      expect(await codeOf(tx, insertReport(classId, ids[1], "partial", lessonId(2)))).toBe("42501");
      expect(await links(tx, classId)).toEqual([1, 2, 3, 4, 5]);
    });
  });

  it("after the window: the teacher cannot change it; the branch manager and owner correct and delete, and the links follow", async () => {
    await inRolledBack(async (tx) => {
      const { classId, ids } = await makeClass(tx, plan);
      await setRequestContext(tx, teacherCtx());
      await tx.execute(insertReport(classId, ids[1], "partial", lessonId(2)));
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update class_session set starts_at = starts_at - interval '3 days', ends_at = ends_at - interval '3 days',
                             taught_at = starts_at - interval '3 days' where id = ${ids[1]}`);
      await setRequestContext(tx, teacherCtx());
      expect(await rows(tx, setCoverage(ids[1], "full"))).toHaveLength(0);
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
      // A branch manager of another branch: no row.
      await setRequestContext(tx, ctx("branch_manager", { branchIds: [B2] }));
      expect(await rows(tx, setCoverage(ids[1], "full"))).toHaveLength(0);
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
      await setRequestContext(tx, managerB1());
      expect(await rows(tx, setCoverage(ids[1], "full"))).toHaveLength(1);
      expect(await settings(tx)).toEqual(expectedSettings(managerB1()));
      expect(await links(tx, classId)).toEqual([1, 2, 3, 4, 5]);
      await setRequestContext(tx, ctx("owner"));
      expect(await rows(tx, setCoverage(ids[1], "partial"))).toHaveLength(1);
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
      // Deleting a partial report (owner, branch manager) also moves the links on.
      await setRequestContext(tx, managerB1());
      expect(await rows(tx, sql`delete from lesson_report where class_session_id = ${ids[1]} returning 1`)).toHaveLength(1);
      expect(await links(tx, classId)).toEqual([1, 2, 3, 4, 5]);
    });
  });

  it("the trigger function is a pinned SECURITY DEFINER that PUBLIC cannot execute", async () => {
    await inRolledBack(async (tx) => {
      const [f] = await rows<{ secdef: boolean; config: string[]; public_exec: boolean }>(
        tx,
        sql`select p.prosecdef as secdef, p.proconfig as config,
                   exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec
              from pg_proc p where p.oid = 'public.lesson_report_relink()'::regprocedure`,
      );
      expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], public_exec: false });
      const triggers = await rows<{ tgname: string }>(
        tx,
        sql`select tgname from pg_trigger where tgrelid = 'public.lesson_report'::regclass and tgfoid = 'public.lesson_report_relink()'::regprocedure order by tgname`,
      );
      expect(triggers.map((t) => t.tgname)).toEqual(["lesson_report_lock_plan", "lesson_report_relink"]);
    });
  });
});

describe("lock order: a report save never holds a lesson while waiting for the class", () => {
  it("a syllabus writer holding the course plan renumbers the report's lesson while the save waits on the class", async () => {
    // Seed class TN1-A (branch 1): a taught session with a full report. Writer W (owner) starts
    // a syllabus save (syllabus row -> course -> classes -> sessions). Saver S (branch manager)
    // replaces the report with a partial one: its BEFORE trigger waits for the class row before
    // the foreign keys key-share the session and the lesson, so W can renumber that lesson.
    const C1 = sc.classes.find((c) => c.code === "TN1-A")!;
    const rep = sc.lessonReports.find((r) => r.classId === C1.id && r.coverage === "full" && r.syllabusLessonId)!;
    let releaseWriter!: () => void;
    const writerMayFinish = new Promise<void>((r) => (releaseWriter = r));
    let writerLocked!: () => void;
    const planLocked = new Promise<void>((r) => (writerLocked = r));
    let renumber = "not run";

    const writer = inRolledBack(
      async (tx) => {
        await tx.execute(sql`update syllabus set version = version + 1 where course_id = ${C1.courseId}`);
        writerLocked();
        await writerMayFinish;
        await tx.execute(sql`set local lock_timeout = '3s'`);
        renumber = await codeOf(tx, sql`update syllabus_lesson set sequence_no = sequence_no + 10000 where id = ${rep.syllabusLessonId}`);
      },
      ctx("owner"),
      app2.db,
    );
    await planLocked;
    let saved = "not run";
    const saver = inRolledBack(
      async (tx) => {
        await tx.execute(sql`set local lock_timeout = '10s'`);
        await tx.execute(sql`delete from lesson_report where id = ${rep.id}`);
        saved = await codeOf(tx, insertReport(C1.id, rep.classSessionId, "partial", rep.syllabusLessonId));
      },
      managerB1(),
    );
    // Wait until the saver is blocked on a lock, then let the writer renumber the lesson.
    for (let i = 0; i < 100; i++) {
      const [w] = await owner`select count(*)::int as n from pg_locks where not granted`;
      if (w.n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    releaseWriter();
    await writer;
    await saver;
    expect(renumber).toBe("ok");
    expect(saved).toBe("ok");
  });
});

describe("app_lesson_report_prefill (#92 AC1, AC3)", () => {
  type Prefill = {
    syllabus_lesson_id: string | null;
    title: string | null;
    carry_over_class_session_id: string | null;
    carry_over_syllabus_lesson_id: string | null;
    carry_over: Record<string, string> | null;
  };
  const prefill = (tx: Tx, sessionId: string) =>
    rows<Prefill>(
      tx,
      sql`select syllabus_lesson_id, title, carry_over_class_session_id, carry_over_syllabus_lesson_id, carry_over
            from app_lesson_report_prefill(${sessionId})`,
    );
  const lesson = (n: number) => sc.syllabusLessons.find((l) => l.id === lessonId(n))!;

  it("the teacher gets the lesson and the carry-over of a session another teacher taught and reported", async () => {
    await inRolledBack(async (tx) => {
      const { classId, ids } = await makeClass(tx, [
        { status: "taught", when: "past", lesson: 1, teacher: OTHER, coverage: "full" },
        { status: "taught", when: "past", lesson: 2, teacher: OTHER, coverage: "partial" },
        { status: "scheduled", when: "future", lesson: 3 },
        { status: "scheduled", when: "future", lesson: 4 },
      ]);
      // The owner's partial report re-linked the class: the next session repeats lesson 2.
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3]);
      await setRequestContext(tx, teacherCtx());
      // The teacher cannot read the previous session or its report directly.
      expect(await rows(tx, sql`select id from class_session where id = ${ids[1]}`)).toEqual([]);
      expect(await rows(tx, sql`select id from lesson_report where class_session_id = ${ids[1]}`)).toEqual([]);
      expect(await prefill(tx, ids[2])).toEqual([
        {
          syllabus_lesson_id: lessonId(2),
          title: lesson(2).title,
          carry_over_class_session_id: ids[1],
          carry_over_syllabus_lesson_id: lessonId(2),
          carry_over: { grammar: "Thì hiện tại (mẫu)" },
        },
      ]);
      expect(await settings(tx)).toEqual(expectedSettings(teacherCtx()));
      // The session after it: the previous one is not taught yet, so no carry-over.
      expect(await prefill(tx, ids[3])).toEqual([
        { syllabus_lesson_id: lessonId(3), title: lesson(3).title, carry_over_class_session_id: null, carry_over_syllabus_lesson_id: null, carry_over: null },
      ]);
    });
  });

  it("a full previous report gives no carry-over; a cancelled session in between is skipped; no lesson gives an empty lesson (AC5)", async () => {
    await inRolledBack(async (tx) => {
      const { classId, ids } = await makeClass(tx, [
        { status: "taught", when: "past", lesson: 1, coverage: "partial" },
        { status: "cancelled", when: "future" },
        { status: "scheduled", when: "future", lesson: 2 },
      ]);
      expect(await links(tx, classId, teacherCtx())).toEqual([1, null, 1]);
      const [afterCancelled] = await prefill(tx, ids[2]);
      expect(afterCancelled).toMatchObject({ syllabus_lesson_id: lessonId(1), carry_over_class_session_id: ids[0] });
      // Without a lesson the lesson columns are empty (the form starts empty, AC5); the carry-over stays.
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update class_session set syllabus_lesson_id = null where id = ${ids[2]}`);
      await setRequestContext(tx, teacherCtx());
      expect(await prefill(tx, ids[2])).toEqual([
        {
          syllabus_lesson_id: null,
          title: null,
          carry_over_class_session_id: ids[0],
          carry_over_syllabus_lesson_id: lessonId(1),
          carry_over: { grammar: "Thì hiện tại (mẫu)" },
        },
      ]);
    });
    await inRolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [
        { status: "taught", when: "past", lesson: 1, coverage: "full" },
        { status: "scheduled", when: "future", lesson: 2 },
      ]);
      await setRequestContext(tx, teacherCtx());
      expect(await prefill(tx, ids[1])).toEqual([
        { syllabus_lesson_id: lessonId(2), title: lesson(2).title, carry_over_class_session_id: null, carry_over_syllabus_lesson_id: null, carry_over: null },
      ]);
    });
  });

  it("who gets a row: the session's teacher and substitute and the student-records roles of the branch; not HR, other teachers, other branches or tenants", async () => {
    await inRolledBack(async (tx) => {
      const { ids } = await makeClass(tx, [
        { status: "taught", when: "past", lesson: 1, teacher: OTHER, coverage: "partial" },
        { status: "scheduled", when: "future", lesson: 1, teacher: OTHER, substitute: ME.id },
        { status: "scheduled", when: "future", lesson: 2, teacher: OTHER },
      ]);
      const count = async (c: RequestContext, id: string) => {
        await setRequestContext(tx, c);
        return (await prefill(tx, id)).length;
      };
      expect(await count(teacherCtx(), ids[1])).toBe(1); // substitute
      expect(await count(teacherCtx(), ids[2])).toBe(0); // another teacher's session
      for (const role of ["owner", "branch_manager", "sales", "accountant"] as const) {
        expect(await count(ctx(role, role === "owner" ? {} : { branchIds: [B1] }), ids[1]), role).toBe(1);
      }
      expect(await count(ctx("sales"), ids[1])).toBe(0); // the seed's sales user works at branch 2 only
      expect(await count(ctx("hr", { branchIds: [B1, B2] }), ids[1])).toBe(0);
      expect(await count(ctx("branch_manager", { branchIds: [B2] }), ids[1])).toBe(0);
      expect(await count(ctx("owner", {}, B), ids[1])).toBe(0);
      expect(await count({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] }, ids[1])).toBe(0);
    });
  });

  it("is a pinned SECURITY DEFINER that only iem_app may execute", async () => {
    await inRolledBack(async (tx) => {
      const [f] = await rows<{ secdef: boolean; config: string[]; public_exec: boolean; app_exec: boolean }>(
        tx,
        sql`select p.prosecdef as secdef, p.proconfig as config,
                   exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
                   has_function_privilege(current_user, p.oid, 'EXECUTE') as app_exec
              from pg_proc p where p.oid = 'public.app_lesson_report_prefill(uuid)'::regprocedure`,
      );
      expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], public_exec: false, app_exec: true });
    });
  });
});

describe("audit actions lesson_report.saved and lesson_report.corrected", () => {
  const classId = sc.classes[0].id;
  const saved = { classId, syllabusLessonId: lessonId(1), coverage: "partial", created: true, fields: ["coverage", "topic", "carryOver"] };
  const corrected = {
    classId,
    syllabusLessonId: null,
    previousCoverage: "partial",
    coverage: "full",
    created: false,
    fields: ["coverage", "carryOver"],
    afterWindow: true,
    reasonCode: "late_report",
  };

  it("the allowlist keeps the codes and drops free text; no key is one the sanitiser drops", () => {
    expect(validateAuditMetadata("lesson_report.saved", saved)).toEqual({ data: saved, dropped: [] });
    expect(validateAuditMetadata("lesson_report.corrected", corrected)).toEqual({ data: corrected, dropped: [] });
    const withText = validateAuditMetadata("lesson_report.corrected", {
      ...corrected,
      reason: "Giáo viên quên (mẫu)",
      teacherNote: "x",
      reasonCode: "free text",
    });
    expect(withText.dropped.sort()).toEqual(["reason", "reasonCode", "teacherNote"]);
    for (const key of [...Object.keys(saved), ...Object.keys(corrected)]) expect(isForbiddenMetadataKey(key), key).toBe(false);
  });

  it("the database accepts both actions (rolled back, never committed)", async () => {
    await inRolledBack(async (tx) => {
      const entity = sc.lessonReports[0].id;
      await writeAudit(tx, { action: "lesson_report.saved", entityType: "lesson_report", entityId: entity, metadata: saved });
      await writeAudit(tx, { action: "lesson_report.corrected", entityType: "lesson_report", entityId: entity, metadata: corrected });
      const r = await rows<{ action: string; data: unknown }>(
        tx,
        sql`select action, data from audit_log where entity_id = ${entity} and action like 'lesson_report.%' order by action`,
      );
      expect(r).toEqual([
        { action: "lesson_report.corrected", data: corrected },
        { action: "lesson_report.saved", data: saved },
      ]);
    });
  });
});

describe("rollback of 0027", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0027_lesson_report_save.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0027_lesson_report_save.sql"), "utf8");
  const state = async (tx: postgres.TransactionSql) => ({
    functions: (await tx`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace
                         and proname in ('lesson_report_relink', 'app_lesson_report_prefill')`)[0].n,
    triggers: (await tx`select count(*)::int as n from pg_trigger
                        where tgname in ('lesson_report_lock_plan', 'lesson_report_relink')`)[0].n,
    taughtCheck: (await tx`select position('not taught' in prosrc) > 0 as b from pg_proc
                           where oid = 'public.lesson_report_guard()'::regprocedure`)[0].b,
    actions: (await tx`select position('lesson_report.saved' in pg_get_constraintdef(oid)) > 0 as b from pg_constraint
                       where conname = 'audit_log_action_check'`)[0].b,
  });

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: Record<string, unknown> = {};
    try {
      await owner.begin(async (tx) => {
        seen.before = await state(tx);
        // Rows other test files committed with later actions (portal.*, auth.*) would fail the restored CHECK.
        await dropAuditRowsOutside(tx, downSql);
        await tx.unsafe(downSql);
        seen.down = await state(tx);
        await tx.unsafe(upSql);
        seen.up = await state(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    const applied = { functions: 2, triggers: 2, taughtCheck: true, actions: true };
    expect(seen).toEqual({ before: applied, down: { functions: 0, triggers: 0, taughtCheck: false, actions: false }, up: applied });
  });

  it("refuses while audit_log holds the new actions", async () => {
    let message = "";
    try {
      await owner.begin(async (tx) => {
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'lesson_report.saved', 'lesson_report')`;
        await tx`alter table audit_log force row level security`;
        await tx.unsafe(downSql);
        throw new Rollback();
      });
    } catch (e) {
      if (e instanceof Rollback) throw new Error("the rollback did not refuse");
      message = (e as Error).message;
    }
    expect(message).toMatch(/audit_log has lesson_report.saved or lesson_report.corrected entries/);
  });
});
