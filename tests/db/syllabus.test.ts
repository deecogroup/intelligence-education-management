// Course syllabus editor (issue #90): the service against the seeded database as the APP role
// (iem_app). Every test runs in a transaction that is rolled back.
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { syllabus, syllabusLesson, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getSyllabus, saveSyllabus, type SyllabusView } from "@/features/syllabus/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_SYLLABUS_LESSONS, SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, TB] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
type Ctx = PermissionContext & { branchIds: string[] };
const ctx = (role: StaffRole): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});

const SCHED = A.records.schedule;
/** Offered only at branch 1 (the branch manager's), with one class, taught and planned sessions. */
const B1_COURSE = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1 && c.billingUnit === "sessions")!;
const B1_CLASS = SCHED.classes.find((k) => k.courseId === B1_COURSE.id)!;
/** Offered at both branches: only the owner edits it (row 30). */
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: Ctx, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(
    c,
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

/** The view turned back into save input (unchanged), for tests to edit. */
type LessonIn = {
  id?: string;
  title: string;
  vocabulary: string;
  grammar: string;
  skills: string;
  materials: { label: string; url: string }[];
  plannedExercises: { title: string; instructions: string }[];
};
const asInput = (v: SyllabusView): { courseId: string; version: number; lessons: LessonIn[] } => ({
  courseId: v.courseId,
  version: v.version,
  lessons: v.lessons.map((l) => ({
    id: l.id,
    title: l.title,
    vocabulary: l.vocabulary ?? "",
    grammar: l.grammar ?? "",
    skills: l.skills ?? "",
    materials: l.materials,
    plannedExercises: l.plannedExercises.map((e) => ({ title: e.title, instructions: e.instructions ?? "" })),
  })),
});

const sessionsOfClass = (tx: Tx) =>
  tx.execute(sql`select cs.sequence_no as seq, cs.status, cs.syllabus_lesson_id as "lessonId", l.sequence_no as "lessonNo", r.coverage
                   from class_session cs
                   left join syllabus_lesson l on l.id = cs.syllabus_lesson_id
                   left join lesson_report r on r.class_session_id = cs.id
                  where cs.class_id = ${B1_CLASS.id}
                  order by cs.starts_at, cs.sequence_no, cs.id`) as unknown as Promise<
    { seq: number; status: string; lessonId: string | null; lessonNo: number | null; coverage: string | null }[]
  >;

/**
 * The lesson each untaught session should have under the #99 rule (0026, defaults row 93): date
 * order, taught sessions keep theirs and move the pointer (a partly covered lesson repeats),
 * cancelled ones get none, the others take the next lesson in turn.
 */
function expectedLinks(sessions: Awaited<ReturnType<typeof sessionsOfClass>>, byNumber: Map<number, string>): (string | null)[] {
  let next = 1;
  return sessions.map((s) => {
    if (s.status === "taught") {
      if (s.lessonNo !== null) next = s.coverage === "partial" ? s.lessonNo : s.lessonNo + 1;
      else if (s.coverage !== "partial") next += 1;
      return s.lessonId;
    }
    if (s.status === "cancelled") return null;
    return byNumber.get(next++) ?? null;
  });
}

const auditOf = (tx: Tx, id: string) =>
  tx.execute(sql`select data from audit_log where action = 'syllabus.changed' and entity_id = ${id} order by id`) as unknown as Promise<{ data: Record<string, unknown> }[]>;

describe("getSyllabus (AC1, AC5)", () => {
  it("lists the lessons in order, marks taught ones, and is editable by the branch manager", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("branch_manager"), B1_COURSE.id))!;
      expect(v.lessons.map((l) => l.sequenceNo)).toEqual(Array.from({ length: SEED_SYLLABUS_LESSONS }, (_, i) => i + 1));
      expect(v.canEdit).toBe(true);
      expect(v.sessionCount).toBe(B1_COURSE.sessionCount);
      expect(v.lessons[0].taught).toBe(true);
      expect(v.lessons.at(-1)!.taught).toBe(false);
      expect(v.lessons[0].materials[0].url).toMatch(/^https:/);
    });
  });

  it.each(["sales", "accountant", "hr", "teacher"] as const)("%s reads it but cannot edit", async (role) => {
    await inRollback(ctx(role), async (tx) => {
      const v = await getSyllabus(tx, ctx(role), B1_COURSE.id);
      expect(v?.lessons.length).toBe(SEED_SYLLABUS_LESSONS);
      expect(v?.canEdit).toBe(false);
    });
  });

  it("a course of another center is not found", async () => {
    const owner = TB.users.find((u) => u.role === "owner")!;
    const c: Ctx = { tenantId: TB.id, userId: owner.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
    await inRollback(c, async (tx) => {
      expect(await getSyllabus(tx, c, B1_COURSE.id)).toBeNull();
      const r = await saveSyllabus({ tx }, c, { courseId: B1_COURSE.id, version: 1, lessons: [] });
      expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("saveSyllabus (AC1–AC5)", () => {
  it("edits, reorders and adds lessons; sessions not yet taught follow in date order; audited", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("branch_manager"), B1_COURSE.id))!;
      const input = asInput(v);
      const n = input.lessons.length;
      // Swap the last two (not taught), edit the first (taught: editable), add one at the end.
      [input.lessons[n - 2], input.lessons[n - 1]] = [input.lessons[n - 1], input.lessons[n - 2]];
      input.lessons[0].title = "Bài 1: Chủ đề đã sửa (mẫu)";
      input.lessons.push({ title: "Bài mới (mẫu)", vocabulary: "a\nb", grammar: "", skills: "", materials: [], plannedExercises: [{ title: "Bài tập mới", instructions: "" }] });
      const r = await saveSyllabus({ tx }, ctx("branch_manager"), input);
      expect(r).toEqual({ ok: true, data: { version: v.version + 1 } });

      const after = (await getSyllabus(tx, ctx("branch_manager"), B1_COURSE.id))!;
      expect(after.version).toBe(v.version + 1);
      expect(after.lessons.map((l) => l.id).slice(0, n)).toEqual(input.lessons.slice(0, n).map((l) => l.id));
      expect(after.lessons[0].title).toBe("Bài 1: Chủ đề đã sửa (mẫu)");
      expect(after.lessons[n]).toMatchObject({ title: "Bài mới (mẫu)", vocabulary: "a\nb", grammar: null, sequenceNo: n + 1 });
      expect(after.lessons[n].plannedExercises).toEqual([{ title: "Bài tập mới", instructions: null }]);

      // Sessions not yet taught follow the lessons in date order (#99); taught ones keep theirs.
      const byNumber = new Map(after.lessons.map((l) => [l.sequenceNo, l.id]));
      const before = new Map(v.lessons.map((l) => [l.sequenceNo, l.id]));
      const sessions = await sessionsOfClass(tx);
      expect(sessions.map((s) => s.lessonId)).toEqual(expectedLinks(sessions, byNumber));
      for (const s of sessions) if (s.status === "taught") expect(s.lessonId).toBe(before.get(s.seq) ?? null);
      const [s] = await tx.select({ id: syllabus.id }).from(syllabus).where(eq(syllabus.courseId, B1_COURSE.id));
      const audit = await auditOf(tx, s.id);
      expect(audit.at(-1)!.data).toMatchObject({ courseId: B1_COURSE.id, lessonCount: n + 1, addedCount: 1, changedCount: 3, removedCount: 0 });
      expect(audit.at(-1)!.data.upcomingUpdatedCount).toBeGreaterThan(0);
    });
  });

  it("refuses to remove a taught lesson and changes nothing (AC3)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!;
      const input = asInput(v);
      input.lessons.shift();
      const r = await saveSyllabus({ tx }, ctx("owner"), input);
      expect(r).toMatchObject({ ok: false, error: { code: "syllabus.lesson_taught" } });
      expect((await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!.version).toBe(v.version);
    });
  });

  it("removes a lesson not yet taught; its sessions follow the remaining lessons", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!;
      const input = asInput(v);
      const gone = input.lessons.pop()!;
      const r = await saveSyllabus({ tx }, ctx("owner"), input);
      expect(r.ok).toBe(true);
      expect(await tx.select().from(syllabusLesson).where(eq(syllabusLesson.id, gone.id!))).toHaveLength(0);
      // No untaught session points at the removed lesson; they follow the remaining lessons (#99).
      const sessions = await sessionsOfClass(tx);
      expect(sessions.some((x) => x.lessonId === gone.id)).toBe(false);
      const left = (await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!;
      expect(sessions.map((x) => x.lessonId)).toEqual(expectedLinks(sessions, new Map(left.lessons.map((l) => [l.sequenceNo, l.id]))));
    });
  });

  it("answers conflict.stale for an old version", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!;
      expect(await saveSyllabus({ tx }, ctx("owner"), asInput(v))).toMatchObject({ ok: true });
      expect(await saveSyllabus({ tx }, ctx("owner"), asInput(v))).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("creates the syllabus of a course that has none (version 0)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [c] = (await tx.execute(sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
          values (${A.id}, 'Khoá chưa có chương trình (Mẫu)', 'sessions', 4, 90) returning id`)) as unknown as { id: string }[];
      await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${B1})`);
      const v = (await getSyllabus(tx, ctx("owner"), c.id))!;
      expect(v).toMatchObject({ version: 0, lessons: [] });
      const r = await saveSyllabus({ tx }, ctx("owner"), {
        courseId: c.id,
        version: 0,
        lessons: [{ title: "Bài 1", vocabulary: "", grammar: "", skills: "", materials: [{ label: "", url: "https://example.com/a" }], plannedExercises: [] }],
      });
      expect(r).toEqual({ ok: true, data: { version: 1 } });
      expect((await getSyllabus(tx, ctx("owner"), c.id))!.lessons).toHaveLength(1);
    });
  });

  it("refuses links that are not http(s), with the lesson's field path", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!;
      const input = asInput(v);
      input.lessons[2].materials = [{ label: "x", url: "javascript:alert(1)" }];
      input.lessons[3].title = "  ";
      const r = await saveSyllabus({ tx }, ctx("owner"), input);
      expect(r).toMatchObject({
        ok: false,
        error: { code: "validation.invalid", fields: { "lessons.2.materials.0.url": "syllabus.invalid_link", "lessons.3.title": "validation.required" } },
      });
    });
  });

  it("refuses a lesson id of another course (stale)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("owner"), B1_COURSE.id))!;
      const other = (await tx.select({ id: syllabusLesson.id }).from(syllabusLesson).where(and(eq(syllabusLesson.courseId, SHARED.id))))[0];
      const input = asInput(v);
      input.lessons.push({ ...input.lessons[0], id: other.id });
      expect(await saveSyllabus({ tx }, ctx("owner"), input)).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("the branch manager cannot edit a course offered at another branch too (row 30)", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const v = (await getSyllabus(tx, ctx("branch_manager"), SHARED.id))!;
      expect(v.canEdit).toBe(false);
      await expect(saveSyllabus({ tx }, ctx("branch_manager"), asInput(v))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("the branch manager cannot edit a course withdrawn from another branch while a class still runs there (0024)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // The owner withdraws the shared course from branch 2; its branch-2 class keeps running.
      const B2 = A.branches[1].id;
      await tx.execute(sql`delete from course_fee where course_id = ${SHARED.id} and branch_id = ${B2}`);
      await tx.execute(sql`delete from course_branch where course_id = ${SHARED.id} and branch_id = ${B2}`);
      expect(SCHED.classes.some((k) => k.courseId === SHARED.id && k.branchId === B2)).toBe(true);
      await setRequestContext(tx, ctx("branch_manager"));
      const [m] = (await tx.execute(sql`select app_can_manage_course(${SHARED.id}::uuid) as ok, app_course_has_class_outside(${SHARED.id}::uuid) as outside`)) as unknown as {
        ok: boolean;
        outside: boolean;
      }[];
      expect(m).toEqual({ ok: false, outside: true });
      const v = (await getSyllabus(tx, ctx("branch_manager"), SHARED.id))!;
      expect(v.canEdit).toBe(false);
      await expect(saveSyllabus({ tx }, ctx("branch_manager"), asInput(v))).rejects.toBeInstanceOf(ForbiddenError);
      const rows = await tx.update(syllabusLesson).set({ title: "x" }).where(eq(syllabusLesson.courseId, SHARED.id)).returning({ id: syllabusLesson.id });
      expect(rows).toHaveLength(0);
    });
  });

  it("app_course_has_class_outside is false for the branch manager's own course and for the owner", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const probe = sql`select app_current_actor_type() as actor, app_current_user_id() as "user", app_current_role() as role,
                               app_current_branch_ids()::text as branches, (select count(*)::int from class) as classes`;
      const [before] = (await tx.execute(probe)) as unknown as Record<string, unknown>[];
      const [m] = (await tx.execute(sql`select app_course_has_class_outside(${B1_COURSE.id}::uuid) as outside`)) as unknown as { outside: boolean }[];
      expect(m.outside).toBe(false);
      // It borrows the anonymous context internally; the caller's context comes back unchanged.
      await tx.execute(sql`select app_course_has_class_outside(${SHARED.id}::uuid)`);
      const [after] = (await tx.execute(probe)) as unknown as Record<string, unknown>[];
      expect(after).toEqual(before);
      expect(before.actor).toBe("user");
      await setRequestContext(tx, ctx("owner"));
      const [o] = (await tx.execute(sql`select app_course_has_class_outside(${SHARED.id}::uuid) as outside`)) as unknown as { outside: boolean }[];
      expect(o.outside).toBe(false);
    });
  });

  it.each(["sales", "accountant", "hr", "teacher"] as const)("%s cannot save (403)", async (role) => {
    await inRollback(ctx(role), async (tx) => {
      await expect(saveSyllabus({ tx }, ctx(role), { courseId: B1_COURSE.id, version: 1, lessons: [] })).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("the database refuses lesson writes by a branch manager on a shared course (RLS)", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const rows = await tx
        .update(syllabusLesson)
        .set({ title: "x" })
        .where(eq(syllabusLesson.courseId, SHARED.id))
        .returning({ id: syllabusLesson.id });
      expect(rows).toHaveLength(0);
    });
  });
});
