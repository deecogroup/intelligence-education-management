// Lesson links of a class's sessions (issue #99). The rule lives in the database
// (app_relink_class_lessons / app_relink_course_lessons, migration 0026): sessions in date
// order, taught ones keep their lesson, cancelled ones get none, a partly covered lesson
// repeats, the others take the next lessons in turn (defaults row 94). This module is the
// planners' "re-link" action (AC2) and the one place the services call the functions from.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { schoolClass, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";

/** Re-links one class's untaught sessions; returns how many changed. Writes no audit. */
export async function relinkClassLessons(tx: Tx, classId: string): Promise<number> {
  const [r] = (await tx.execute(sql`select app_relink_class_lessons(${classId}::uuid) as n`)) as unknown as { n: number }[];
  return r.n;
}

/** Re-links every class of a course the caller may plan (syllabus save and import). */
export async function relinkCourseLessons(tx: Tx, courseId: string): Promise<number> {
  const [r] = (await tx.execute(sql`select app_relink_course_lessons(${courseId}::uuid) as n`)) as unknown as { n: number }[];
  return r.n;
}

const relinkSchema = z.strictObject({ classId: z.uuid() });

/**
 * AC2: a planner of the class's branch links the untaught sessions to the syllabus again (for a
 * class generated before its course had a syllabus). Audited as class.lessons_relinked.
 */
export async function relinkLessonsOfClass(
  deps: { tx: Tx; request?: AuditRequest },
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ updated: number }>> {
  authorize(ctx, "write", "classes", null, { entity: { type: "class" } });
  const parsed = relinkSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const classId = parsed.data.classId.toLowerCase();
  const [cls] = await deps.tx
    .select({ id: schoolClass.id, branchId: schoolClass.branchId })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "classes", cls.branchId, { entity: { type: "class", id: cls.id } });
  // In a savepoint: the class can be deleted (P0002) or the role refused by the database (42501)
  // after the checks above; answer those instead of failing the request.
  let updated: number;
  try {
    updated = await deps.tx.transaction((sp) => relinkClassLessons(sp, cls.id));
  } catch (e) {
    const code = sqlState(e);
    if (code === "P0002") return fail("not_found");
    if (code === "42501") return fail("auth.forbidden");
    throw e;
  }
  await writeAudit(deps.tx, {
    action: "class.lessons_relinked",
    entityType: "class",
    entityId: cls.id,
    branchId: cls.branchId,
    metadata: { upcomingUpdatedCount: updated },
    request: deps.request,
  });
  return ok({ updated });
}

function sqlState(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = err?.cause?.code ?? err?.code;
  return typeof code === "string" ? code : undefined;
}
