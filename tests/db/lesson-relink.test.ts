// Migration 0026_lessons_relinked (issue #99): app_relink_class_lessons() and
// app_relink_course_lessons(). Sessions not yet taught follow the next syllabus lesson in date
// order: generation (AC1), the manual re-link after taught sessions without a lesson (AC2,
// defaults row 93), a partly covered lesson repeating (AC3), cancelled and moved sessions
// (AC4), taught links never changing (AC5), and who may run it (defaults row 41: owner, branch
// managers and sales of the class's branch; teachers, HR and accountants never). Runs as the APP
// role; every fixture is written inside a rolled-back transaction, so the seed stays intact.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { SEED_SYLLABUS_LESSONS, SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;

function ctx(role: StaffRole, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
/** Offered at both branches, with a seeded syllabus of SEED_SYLLABUS_LESSONS lessons. */
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
/** The teacher login (teaches at both branches). */
const TEACHER = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const lessonNo = new Map(sc.syllabusLessons.filter((l) => l.courseId === COURSE.id).map((l) => [l.id, l.sequenceNo]));
const lessonId = (n: number) => sc.syllabusLessons.find((l) => l.courseId === COURSE.id && l.sequenceNo === n)!.id;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await withTenant(
      ctx("owner"),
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
  status: "scheduled" | "moved" | "cancelled" | "taught";
  /** Lesson number linked when created (taught sessions keep it). */
  lesson?: number | null;
  /** Taught sessions: a lesson report with this coverage. */
  coverage?: "full" | "partial";
  /** sequence_no; defaults to the position in the list. */
  seq?: number;
};
let fixtureNo = 0;
/**
 * A class of COURSE at `branchId` (as the owner) with one session per spec, in list order by
 * start time: taught sessions in 2020, the others in 2099 (no clash with the seed's sessions).
 */
async function makeClass(tx: Tx, specs: Spec[], branchId = B1): Promise<{ classId: string; sessionIds: string[] }> {
  await setRequestContext(tx, ctx("owner"));
  const code = `RL-${++fixtureNo}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${branchId}, ${COURSE.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${TEACHER.id}, '2020-01-01', 12, 'open') returning id`,
  );
  const sessionIds: string[] = [];
  for (const [i, s] of specs.entries()) {
    const day = s.status === "taught" ? `2020-01-01` : `2099-01-01`;
    const startsAt = sql`(${day}::date + make_interval(days => ${i}) + time '03:00') at time zone 'UTC'`;
    const [row] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, syllabus_lesson_id, status)
          values (${A.id}, ${branchId}, ${c.id}, ${s.seq ?? i + 1}, ${startsAt}, ${startsAt} + interval '90 minutes', ${TEACHER.id},
                  ${s.lesson ? lessonId(s.lesson) : null}, ${s.status}) returning id`,
    );
    sessionIds.push(row.id);
    if (s.coverage) {
      await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, syllabus_lesson_id, coverage, topic)
          values (${A.id}, ${branchId}, ${row.id}, ${c.id}, ${s.lesson ? lessonId(s.lesson) : null}, ${s.coverage}, 'Chủ đề (mẫu)')`);
    }
  }
  return { classId: c.id, sessionIds };
}
/** Lesson numbers of the class's sessions in start order (null: no lesson). */
async function links(tx: Tx, classId: string): Promise<(number | null)[]> {
  await setRequestContext(tx, ctx("owner"));
  const r = await rows<{ syllabus_lesson_id: string | null }>(
    tx,
    sql`select syllabus_lesson_id from class_session where class_id = ${classId} order by starts_at, sequence_no, id`,
  );
  return r.map((x) => (x.syllabus_lesson_id ? lessonNo.get(x.syllabus_lesson_id)! : null));
}
async function relink(tx: Tx, classId: string, who: RequestContext = ctx("owner")): Promise<number> {
  await setRequestContext(tx, who);
  const [r] = await rows<{ n: number }>(tx, sql`select app_relink_class_lessons(${classId}) as n`);
  return Number(r.n);
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("app_relink_class_lessons: the rule (#99)", () => {
  it("generation: session n gets lesson n, sessions past the last lesson none (AC1); a second run changes nothing", async () => {
    expect(SEED_SYLLABUS_LESSONS).toBe(12);
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, Array.from({ length: 15 }, () => ({ status: "scheduled" as const })));
      expect(await relink(tx, classId)).toBe(12);
      expect(await links(tx, classId)).toEqual([...range(1, 12), null, null, null]);
      expect(await relink(tx, classId)).toBe(0);
    });
  });

  it("orders by start time, not sequence_no: a moved or pushed session takes its place in the sequence (AC4)", async () => {
    await inRolledBack(async (tx) => {
      // sequence_no 1, 2, 4, 5, 3 in date order: session 3 was moved after session 5.
      const { classId } = await makeClass(tx, [
        { status: "scheduled", seq: 1, lesson: 1 },
        { status: "scheduled", seq: 2, lesson: 2 },
        { status: "scheduled", seq: 4, lesson: 4 },
        { status: "scheduled", seq: 5, lesson: 5 },
        { status: "moved", seq: 3, lesson: 3 },
      ]);
      expect(await relink(tx, classId)).toBe(3);
      expect(await links(tx, classId)).toEqual([1, 2, 3, 4, 5]);
    });
  });

  it("a cancelled session has no lesson and later sessions move up (AC4)", async () => {
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, [
        { status: "scheduled", lesson: 1 },
        { status: "scheduled", lesson: 2 },
        { status: "cancelled", lesson: 3 },
        { status: "scheduled", lesson: 4 },
        { status: "cancelled" },
        { status: "scheduled", lesson: 5 },
      ]);
      expect(await relink(tx, classId)).toBe(3);
      expect(await links(tx, classId)).toEqual([1, 2, null, 3, null, 4]);
    });
  });

  it("a partly covered lesson repeats in the next untaught session (AC3)", async () => {
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, [
        { status: "taught", lesson: 1, coverage: "full" },
        { status: "taught", lesson: 2, coverage: "partial" },
        { status: "scheduled", lesson: 3 },
        { status: "scheduled", lesson: 4 },
        { status: "scheduled", lesson: 5 },
      ]);
      expect(await relink(tx, classId)).toBe(3);
      expect(await links(tx, classId)).toEqual([1, 2, 2, 3, 4]);
    });
  });

  it("a full report or no report moves on to the next lesson", async () => {
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, [
        { status: "taught", lesson: 1 },
        { status: "taught", lesson: 2, coverage: "full" },
        { status: "scheduled" },
      ]);
      expect(await relink(tx, classId)).toBe(1);
      expect(await links(tx, classId)).toEqual([1, 2, 3]);
    });
  });

  it("taught links never change; the sequence goes on after the lesson last taught (AC5)", async () => {
    await inRolledBack(async (tx) => {
      // Taught out of order (a manager's correction): 3, then 7, then a cancelled one in between.
      const { classId, sessionIds } = await makeClass(tx, [
        { status: "taught", lesson: 3 },
        { status: "taught", lesson: 7 },
        { status: "scheduled", lesson: 1 },
        { status: "cancelled" },
        { status: "scheduled", lesson: 2 },
      ]);
      // Every UPDATE writes a new row version (new ctid): the taught rows must not be written at all.
      const ctids = (q: Tx) =>
        rows<{ ctid: string }>(q, sql`select ctid::text from class_session where id in (${sessionIds[0]}, ${sessionIds[1]}) order by id`);
      const before = await ctids(tx);
      expect(await relink(tx, classId)).toBe(2);
      expect(await links(tx, classId)).toEqual([3, 7, 8, null, 9]);
      expect(await ctids(tx)).toEqual(before);
    });
  });

  it("taught sessions without a lesson count as one lesson each; partly covered ones as none (AC2, defaults row 93)", async () => {
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, [
        { status: "taught" },
        { status: "taught", coverage: "full" },
        { status: "taught", coverage: "partial" },
        { status: "scheduled" },
        { status: "scheduled" },
      ]);
      expect(await relink(tx, classId)).toBe(2);
      expect(await links(tx, classId)).toEqual([null, null, null, 3, 4]);
    });
  });

  it("a course without a syllabus, or sessions past the last lesson, lose their link", async () => {
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, [{ status: "taught", lesson: 12 }, { status: "scheduled", lesson: 5 }]);
      expect(await relink(tx, classId)).toBe(1);
      expect(await links(tx, classId)).toEqual([12, null]);
    });
  });
});

describe("app_relink_course_lessons", () => {
  it("re-links every class of the course the caller may update, and is idempotent", async () => {
    await inRolledBack(async (tx) => {
      const one = await makeClass(tx, [{ status: "taught", lesson: 1, coverage: "partial" }, { status: "scheduled", lesson: 2 }]);
      const two = await makeClass(tx, [{ status: "cancelled", lesson: 1 }, { status: "scheduled" }], B2);
      await setRequestContext(tx, ctx("owner"));
      const [r] = await rows<{ n: number }>(tx, sql`select app_relink_course_lessons(${COURSE.id}) as n`);
      expect(Number(r.n)).toBeGreaterThanOrEqual(3);
      expect(await links(tx, one.classId)).toEqual([1, 1]);
      expect(await links(tx, two.classId)).toEqual([null, 1]);
      await setRequestContext(tx, ctx("owner"));
      const [again] = await rows<{ n: number }>(tx, sql`select app_relink_course_lessons(${COURSE.id}) as n`);
      expect(Number(again.n)).toBe(0);
    });
  });

  it("a sales planner re-links only the classes of their branches", async () => {
    await inRolledBack(async (tx) => {
      const atB1 = await makeClass(tx, [{ status: "scheduled", lesson: 4 }], B1);
      const atB2 = await makeClass(tx, [{ status: "scheduled", lesson: 4 }], B2);
      await setRequestContext(tx, ctx("sales")); // branch 2
      await tx.execute(sql`select app_relink_course_lessons(${COURSE.id})`);
      expect(await links(tx, atB1.classId)).toEqual([4]);
      expect(await links(tx, atB2.classId)).toEqual([1]);
    });
  });
});

describe("who may re-link (defaults row 41; #99 roles)", () => {
  const specs: Spec[] = [{ status: "taught", lesson: 1 }, { status: "scheduled", lesson: 5 }];

  it("owner, branch manager of the branch and sales of the branch may", async () => {
    await inRolledBack(async (tx) => {
      const b1 = await makeClass(tx, specs, B1);
      expect(await relink(tx, b1.classId, ctx("branch_manager"))).toBe(1);
      expect(await links(tx, b1.classId)).toEqual([1, 2]);
      const b2 = await makeClass(tx, specs, B2);
      expect(await relink(tx, b2.classId, ctx("sales"))).toBe(1);
      expect(await links(tx, b2.classId)).toEqual([1, 2]);
    });
  });

  it("teachers (even the class's own), HR and accountants get 42501 and no link changes", async () => {
    await inRolledBack(async (tx) => {
      const { classId } = await makeClass(tx, specs, B1);
      for (const role of ["teacher", "hr", "accountant"] as const) {
        await setRequestContext(tx, ctx(role));
        expect(await codeOf(tx, sql`select app_relink_class_lessons(${classId})`), role).toBe("42501");
        expect(await codeOf(tx, sql`select app_relink_course_lessons(${COURSE.id})`), role).toBe("42501");
      }
      expect(await links(tx, classId)).toEqual([1, 5]);
      // Nor can the teacher write the link directly (class_session_guard, 0015).
      await setRequestContext(tx, ctx("teacher"));
      expect(
        await codeOf(tx, sql`update class_session set syllabus_lesson_id = ${lessonId(2)} where class_id = ${classId} and status = 'scheduled'`),
      ).toBe("42501");
    });
  });

  it("a planner of another branch or another tenant gets 'not found' (P0002) and no link changes", async () => {
    await inRolledBack(async (tx) => {
      const atB1 = await makeClass(tx, specs, B1);
      const atB2 = await makeClass(tx, specs, B2);
      await setRequestContext(tx, ctx("sales")); // branch 2 only
      expect(await codeOf(tx, sql`select app_relink_class_lessons(${atB1.classId})`)).toBe("P0002");
      await setRequestContext(tx, ctx("branch_manager")); // branch 1 only
      expect(await codeOf(tx, sql`select app_relink_class_lessons(${atB2.classId})`)).toBe("P0002");
      await setRequestContext(tx, ctx("owner", B));
      expect(await codeOf(tx, sql`select app_relink_class_lessons(${atB1.classId})`)).toBe("P0002");
      await setRequestContext(tx, ctx("owner", B));
      await tx.execute(sql`select app_relink_course_lessons(${COURSE.id})`);
      expect(await links(tx, atB1.classId)).toEqual([1, 5]);
      expect(await links(tx, atB2.classId)).toEqual([1, 5]);
    });
  });

  it("only iem_app may execute the functions (not PUBLIC)", async () => {
    await inRolledBack(async (tx) => {
      const r = await rows<{ fn: string; pub: boolean; app: boolean; definer: boolean }>(
        tx,
        sql`select p.proname as fn,
                   has_function_privilege('public', p.oid, 'execute') as pub,
                   has_function_privilege('iem_app', p.oid, 'execute') as app,
                   p.prosecdef as definer
              from pg_proc p where p.proname in ('app_relink_class_lessons', 'app_relink_course_lessons') order by 1`,
      );
      expect(r).toEqual([
        { fn: "app_relink_class_lessons", pub: false, app: true, definer: false },
        { fn: "app_relink_course_lessons", pub: false, app: true, definer: false },
      ]);
    });
  });
});
