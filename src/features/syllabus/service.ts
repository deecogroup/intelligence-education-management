// Course syllabus editor (issue #90; defaults rows 30, 49 and 90). The owner, or a branch
// manager for a course offered only at their branches (app_can_manage_course(), the RLS of
// 0022), saves the whole syllabus at once; every staff role that reads courses sees it.
// 0007 order: authorize → zod → re-read under RLS → authorize on the course's branches →
// version check → write → audit, all in the caller's withTenant transaction.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { course, courseBranch, syllabus, syllabusLesson, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { readExercises, readMaterials, saveSyllabusSchema, type Material, type PlannedExercise } from "./schema";

export type SyllabusDeps = { tx: Tx; request?: AuditRequest };

export type SyllabusLessonView = {
  id: string;
  sequenceNo: number;
  title: string;
  vocabulary: string | null;
  grammar: string | null;
  skills: string | null;
  materials: Material[];
  plannedExercises: PlannedExercise[];
  /** Linked to a taught session or a lesson report the reader can see (editors see them all, 0024); it can be edited but not removed (AC3). */
  taught: boolean;
};

export type SyllabusView = {
  courseId: string;
  courseName: string;
  billingUnit: "sessions" | "months";
  /** Sessions of a session-based course (AC2 compares the lesson count with it); null by months. */
  sessionCount: number | null;
  /** 0 when the course has no syllabus yet. */
  version: number;
  lessons: SyllabusLessonView[];
  canEdit: boolean;
};

/** Field errors keyed by path, e.g. `lessons.3.title` (the editor shows them on the lesson). */
function fieldErrors(error: z.ZodError): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.join(".") : "form";
    if (out[key]) continue;
    out[key] = (/^[a-z_]+\.[a-z_]+$/.test(issue.message) ? issue.message : "validation.invalid") as ErrorCode;
  }
  return out;
}

/**
 * Owner: every course. Branch manager: a course offered only at their branches (row 30) that
 * has no class at another branch (0024: they could not see that branch's sessions).
 */
function mayManage(ctx: PermissionContext, c: { branchIds: readonly string[]; classOutside: boolean }): boolean {
  if (!can(ctx, "write", "courses")) return false;
  if (ctx.role === "owner") return true;
  return c.branchIds.length > 0 && c.branchIds.every((b) => can(ctx, "write", "courses", b)) && !c.classOutside;
}

async function courseWithBranches(tx: Tx, ctx: PermissionContext, courseId: string) {
  const [c] = await tx
    .select({ id: course.id, name: course.name, billingUnit: course.billingUnit, sessionCount: course.sessionCount })
    .from(course)
    .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, courseId)));
  if (!c) return null;
  const branchIds = (
    await tx
      .select({ branchId: courseBranch.branchId })
      .from(courseBranch)
      .where(and(eq(courseBranch.tenantId, ctx.tenantId), eq(courseBranch.courseId, c.id)))
  ).map((r) => r.branchId);
  // Only a branch manager's rights depend on it (0024); skip the call for everyone else.
  if (ctx.role !== "branch_manager") return { ...c, branchIds, classOutside: false };
  const [o] = (await tx.execute(sql`select app_course_has_class_outside(${c.id}::uuid) as outside`)) as unknown as { outside: boolean }[];
  return { ...c, branchIds, classOutside: o.outside };
}

/** Ids of the course's lessons that a taught session or a lesson report points at (AC3). */
export async function taughtLessonIds(tx: Tx, courseId: string): Promise<Set<string>> {
  const rows = (await tx.execute(sql`
    select l.id from syllabus_lesson l
     where l.course_id = ${courseId}
       and (exists (select 1 from class_session s where s.tenant_id = l.tenant_id and s.syllabus_lesson_id = l.id and s.status = 'taught')
            or exists (select 1 from lesson_report r where r.tenant_id = l.tenant_id and r.syllabus_lesson_id = l.id))`)) as unknown as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

/** AC1, AC5: the syllabus of a course, read-only for every role that reads courses. */
export async function getSyllabus(tx: Tx, ctx: PermissionContext, courseId: string): Promise<SyllabusView | null> {
  authorize(ctx, "read", "courses", null, { entity: { type: "course", id: courseId } });
  const c = await courseWithBranches(tx, ctx, courseId);
  if (!c) return null;
  const [s] = await tx.select().from(syllabus).where(and(eq(syllabus.tenantId, ctx.tenantId), eq(syllabus.courseId, c.id)));
  const lessons = s
    ? await tx.select().from(syllabusLesson).where(eq(syllabusLesson.syllabusId, s.id)).orderBy(asc(syllabusLesson.sequenceNo))
    : [];
  const taught = lessons.length ? await taughtLessonIds(tx, c.id) : new Set<string>();
  return {
    courseId: c.id,
    courseName: c.name,
    billingUnit: c.billingUnit,
    sessionCount: c.billingUnit === "sessions" ? c.sessionCount : null,
    version: s?.version ?? 0,
    canEdit: mayManage(ctx, c),
    lessons: lessons.map((l) => ({
      id: l.id,
      sequenceNo: l.sequenceNo,
      title: l.title,
      vocabulary: l.vocabulary,
      grammar: l.grammar,
      skills: l.skills,
      materials: readMaterials(l.materials),
      plannedExercises: readExercises(l.plannedExercises),
      taught: taught.has(l.id),
    })),
  };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * AC1–AC4: saves the whole syllabus. Lessons keep their ids; the order given is the lesson
 * order. A lesson left out is removed, unless it is linked to a taught session or a lesson
 * report (AC3: `syllabus.lesson_taught`). Then every session of the course's classes that is
 * not taught is linked again by number (lesson n = session n, none past the last lesson), so
 * those sessions show the updated syllabus (AC4, defaults row 90). One `syllabus.changed` entry.
 */
export async function saveSyllabus(deps: SyllabusDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ version: number }>> {
  authorize(ctx, "write", "courses", null, { entity: { type: "course" } });
  const parsed = saveSyllabusSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;

  const c = await courseWithBranches(tx, ctx, input.courseId);
  if (!c) return fail("not_found");
  // A course offered nowhere is the owner's (row 30); otherwise every branch must be the user's.
  if (ctx.role !== "owner" && c.branchIds.length === 0) {
    throw new ForbiddenError({ ctx, action: "write", resource: "courses", reason: "branch", entity: { type: "course", id: c.id } });
  }
  for (const b of c.branchIds) authorize(ctx, "write", "courses", b, { entity: { type: "course", id: c.id } });
  // A class still running at a branch the course left (class_guard) is out of their sight.
  if (ctx.role !== "owner" && c.classOutside) {
    throw new ForbiddenError({ ctx, action: "write", resource: "courses", reason: "branch", entity: { type: "course", id: c.id } });
  }

  // The syllabus row is the lock: created on the first save, its version bumped on every save.
  let [s] = await tx
    .select()
    .from(syllabus)
    .where(and(eq(syllabus.tenantId, ctx.tenantId), eq(syllabus.courseId, c.id)))
    .for("update");
  if ((s?.version ?? 0) !== input.version) return fail("conflict.stale");
  const newVersion = input.version + 1;

  // Every check before the first write: a refusal leaves nothing behind.
  const existing = s ? await tx.select().from(syllabusLesson).where(eq(syllabusLesson.syllabusId, s.id)) : [];
  const byId = new Map(existing.map((l) => [l.id, l]));
  const keptIds = new Set(input.lessons.flatMap((l) => (l.id ? [l.id] : [])));
  for (const id of keptIds) if (!byId.has(id)) return fail("conflict.stale"); // removed by someone else
  const removed = existing.filter((l) => !keptIds.has(l.id));
  if (removed.length) {
    const taught = await taughtLessonIds(tx, c.id);
    if (removed.some((l) => taught.has(l.id))) return fail("syllabus.lesson_taught", { fields: { form: "syllabus.lesson_taught" } });
  }

  if (!s) {
    const inserted = await tx.insert(syllabus).values({ tenantId: ctx.tenantId, courseId: c.id }).onConflictDoNothing().returning();
    if (inserted.length === 0) return fail("conflict.stale"); // created meanwhile; nothing written
    s = inserted[0];
  } else {
    await tx
      .update(syllabus)
      .set({ version: sql`${syllabus.version} + 1` })
      .where(eq(syllabus.id, s.id));
  }

  // sequence_no is unique and not deferrable (0022): park every existing lesson above the
  // numbers in use (removed ones too, until their sessions are linked away), then number them.
  const park = Math.max(MAX_PARK_BASE, ...existing.map((l) => l.sequenceNo)) + 1;
  for (const [i, l] of existing.entries()) {
    await tx.update(syllabusLesson).set({ sequenceNo: park + i }).where(eq(syllabusLesson.id, l.id));
  }

  let added = 0;
  let changed = 0;
  for (const [i, l] of input.lessons.entries()) {
    const values = {
      sequenceNo: i + 1,
      title: l.title,
      vocabulary: l.vocabulary,
      grammar: l.grammar,
      skills: l.skills,
      materials: l.materials,
      plannedExercises: l.plannedExercises,
    };
    if (!l.id) {
      await tx.insert(syllabusLesson).values({ tenantId: ctx.tenantId, syllabusId: s.id, courseId: c.id, ...values });
      added++;
      continue;
    }
    const before = byId.get(l.id)!;
    const contentChanged =
      before.title !== l.title ||
      before.vocabulary !== l.vocabulary ||
      before.grammar !== l.grammar ||
      before.skills !== l.skills ||
      !sameJson(readMaterials(before.materials), l.materials) ||
      !sameJson(readExercises(before.plannedExercises), l.plannedExercises);
    if (contentChanged || before.sequenceNo !== i + 1) changed++;
    await tx
      .update(syllabusLesson)
      .set(contentChanged ? { ...values, version: sql`${syllabusLesson.version} + 1` } : { sequenceNo: i + 1 })
      .where(eq(syllabusLesson.id, l.id));
  }

  // AC4: sessions not yet taught follow the syllabus by number. Taught sessions keep their link.
  const upcomingUpdatedCount = await relinkSessions(tx, s.id, c.id);

  if (removed.length) {
    await tx.delete(syllabusLesson).where(inArray(syllabusLesson.id, removed.map((l) => l.id)));
  }

  await writeAudit(tx, {
    action: "syllabus.changed",
    entityType: "syllabus",
    entityId: s.id,
    branchId: null,
    metadata: {
      courseId: c.id,
      lessonCount: input.lessons.length,
      addedCount: added,
      changedCount: changed,
      removedCount: removed.length,
      upcomingUpdatedCount,
    },
    request: deps.request,
  });
  return ok({ version: newVersion });
}

/** Lowest parking number for the two-step renumbering (above any real lesson number). */
const MAX_PARK_BASE = 10_000;

/**
 * Links every session of the course's classes that is not taught to the lesson with its
 * number, or to none past the last lesson. Returns how many sessions changed.
 */
export async function relinkSessions(tx: Tx, syllabusId: string, courseId: string): Promise<number> {
  const rows = (await tx.execute(sql`
    with target as (
      select cs.id, l.id as lesson_id
        from class_session cs
        join class k on k.tenant_id = cs.tenant_id and k.id = cs.class_id and k.course_id = ${courseId}
        left join syllabus_lesson l on l.tenant_id = cs.tenant_id and l.syllabus_id = ${syllabusId} and l.sequence_no = cs.sequence_no
       where cs.status <> 'taught'
         and cs.syllabus_lesson_id is distinct from l.id)
    update class_session cs set syllabus_lesson_id = target.lesson_id
      from target where cs.id = target.id and cs.status <> 'taught'
    returning cs.id`)) as unknown as { id: string }[];
  return rows.length;
}
