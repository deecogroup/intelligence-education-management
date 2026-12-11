// Sessions follow the syllabus lessons (issue #99) through the class services, as the APP role
// under row-level security: a new class's sessions take the course's lessons in date order
// (AC1), and the planners' re-link action (AC2) with its audit entry and who may run it. The
// rule itself (cancelled sessions, partly covered lessons, taught links) is tested against the
// database functions in lesson-relink.test.ts. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { relinkLessonsOfClass } from "@/features/classes/lessons";
import { createClass, getClassDetail } from "@/features/classes/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_SYLLABUS_LESSONS, SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const { rooms, teachers, classes: seedClasses } = A.records.schedule;
const [starters] = A.records.courses;
const [T1] = teachers;
// Phòng 102: free on Monday and Wednesday evenings (Phòng 101 holds TN1-A then; no double booking since 0086).
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!;
const tn1a = seedClasses.find((c) => c.code === "TN1-A")!; // branch 1, with taught sessions

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

const lessonNumbers = (tx: Tx, classId: string) =>
  tx.execute(sql`select s.sequence_no as seq, s.status, l.sequence_no as lesson, r.coverage
                   from class_session s left join syllabus_lesson l on l.id = s.syllabus_lesson_id
                   left join lesson_report r on r.class_session_id = s.id
                  where s.class_id = ${classId} order by s.starts_at, s.sequence_no`) as unknown as Promise<
    { seq: number; status: string; lesson: number | null; coverage: string | null }[]
  >;

describe("lesson links of a class's sessions (#99)", () => {
  it("AC1: a new class's sessions take the course's lessons in order; sessions past the last lesson have none", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => {
      const r = await createClass({ tx }, bm, {
        branchId: B1,
        courseId: starters.id,
        code: "BH-01",
        name: "Lớp Bài Học (mẫu)",
        startDate: "2027-01-04",
        slots: [
          { weekday: 1, startTime: "18:00", endTime: "19:30" },
          { weekday: 3, startTime: "18:00", endTime: "19:30" },
        ],
        teacherId: T1.id,
        roomId: roomB1.id,
        maxStudents: 10,
        minStudents: null,
        clashOverride: { reasonCode: "other" }, // teacher 1's seeded class meets at the same times (#100)
      });
      if (!r.ok) throw new Error(JSON.stringify(r));
      const detail = await getClassDetail(tx, bm, r.data.id);
      return { rows: await lessonNumbers(tx, r.data.id), detail };
    });
    expect(seen.rows.length).toBe(starters.sessionCount);
    expect(seen.rows.map((r) => r.lesson)).toEqual(seen.rows.map((_, i) => (i < SEED_SYLLABUS_LESSONS ? i + 1 : null)));
    expect(seen.detail!.sessions[0]).toMatchObject({ lessonNumber: 1, lessonTitle: expect.any(String) });
    expect(seen.detail!.sessions.at(-1)).toMatchObject({ lessonNumber: null, lessonTitle: null });
  });

  it("AC2: a planner re-links an existing class's untaught sessions; taught ones keep theirs; audited", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => {
      const before = await lessonNumbers(tx, tn1a.id);
      // As if the class had been generated before the syllabus existed.
      await tx.execute(sql`update class_session set syllabus_lesson_id = null where class_id = ${tn1a.id} and status <> 'taught'`);
      const r = await relinkLessonsOfClass({ tx }, bm, { classId: tn1a.id });
      const after = await lessonNumbers(tx, tn1a.id);
      const audit = (await tx.execute(
        sql`select data from audit_log where action = 'class.lessons_relinked' and entity_id = ${tn1a.id} order by id desc limit 1`,
      )) as unknown as { data: Record<string, unknown> }[];
      return { before, after, r, audit };
    });
    expect(seen.r.ok).toBe(true);
    // Every untaught session had lost its lesson: each one linked again counts once.
    const untaught = seen.after.filter((s) => s.status !== "taught" && s.lesson !== null).length;
    expect(untaught).toBeGreaterThan(0);
    expect(seen.r).toEqual({ ok: true, data: { updated: untaught } });
    // Taught sessions keep their lessons; the rest continue after the last taught lesson.
    const taught = seen.before.filter((s) => s.status === "taught");
    expect(seen.after.filter((s) => s.status === "taught")).toEqual(taught);
    // A partly covered last lesson is repeated (AC3), otherwise the next one follows.
    const last = taught.at(-1)!;
    const first = seen.after.find((s) => s.status !== "taught" && s.status !== "cancelled")!;
    expect(first.lesson).toBe(last.lesson! + (last.coverage === "partial" ? 0 : 1));
    expect(seen.audit[0].data).toEqual({ upcomingUpdatedCount: untaught });
  });

  it.each(["teacher", "accountant", "hr"] as const)("AC2: %s may not re-link (403)", async (role) => {
    const c = ctx(role);
    await expect(rolledBack(c, (tx) => relinkLessonsOfClass({ tx }, c, { classId: tn1a.id }))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("AC2: sales of another branch cannot see the class (not_found); bad input is refused", async () => {
    const sales = ctx("sales");
    expect(sales.branchIds).not.toContain(B1);
    expect(await rolledBack(sales, (tx) => relinkLessonsOfClass({ tx }, sales, { classId: tn1a.id }))).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await rolledBack(sales, (tx) => relinkLessonsOfClass({ tx }, sales, { classId: "x" }))).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});
