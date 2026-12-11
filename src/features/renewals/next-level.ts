// Read helpers of the next-level proposal (issue #146, slice C). `renewal_rule` and `renewal` are slice
// B's tables; slice C reads them only through these two functions (row security applies: the readers
// are the renewal readers, so sales read them, HR and teachers never reach them) and writes them only
// through `app_renewal_open_next_level` + `auditRenewalSync` (./sync.ts). Contract: docs/specs/architecture.md
// section 4 "Migrated: next-level proposal".
import { and, eq, inArray } from "drizzle-orm";
import { course, courseBranch, renewal, renewalRule, type RenewalDueReason, type RenewalStatus, type Tx } from "@/db";
import type { PermissionContext } from "@/lib/permissions/map";

/** The course the renewal rule of `courseId` at `branchId` names as next, when it is offered at that branch; else null. */
export async function nextCourseRule(
  tx: Tx,
  ctx: PermissionContext,
  input: { courseId: string; branchId: string },
): Promise<{ nextCourseId: string; nextCourseName: string } | null> {
  const [row] = await tx
    .select({ nextCourseId: renewalRule.nextCourseId, nextCourseName: course.name })
    .from(renewalRule)
    .innerJoin(course, and(eq(course.tenantId, renewalRule.tenantId), eq(course.id, renewalRule.nextCourseId)))
    .innerJoin(
      courseBranch,
      and(eq(courseBranch.tenantId, renewalRule.tenantId), eq(courseBranch.courseId, renewalRule.nextCourseId), eq(courseBranch.branchId, renewalRule.branchId)),
    )
    .where(and(eq(renewalRule.tenantId, ctx.tenantId), eq(renewalRule.courseId, input.courseId), eq(renewalRule.branchId, input.branchId)));
  return row && row.nextCourseId ? { nextCourseId: row.nextCourseId, nextCourseName: row.nextCourseName } : null;
}

export type EnrolmentRenewal = { id: string; status: RenewalStatus; dueReason: RenewalDueReason; nextCourseId: string | null };

/** The renewal of each enrolment that has one (one per enrolment), in one statement. */
export async function renewalsForEnrolments(
  tx: Tx,
  ctx: PermissionContext,
  enrolmentIds: readonly string[],
): Promise<Map<string, EnrolmentRenewal>> {
  if (enrolmentIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: renewal.id, enrolmentId: renewal.enrolmentId, status: renewal.status, dueReason: renewal.dueReason, nextCourseId: renewal.nextCourseId })
    .from(renewal)
    .where(and(eq(renewal.tenantId, ctx.tenantId), inArray(renewal.enrolmentId, [...enrolmentIds])));
  return new Map(rows.map((r) => [r.enrolmentId, { id: r.id, status: r.status, dueReason: r.dueReason, nextCourseId: r.nextCourseId }]));
}
