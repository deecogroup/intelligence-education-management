import { and, asc, eq, sql } from "drizzle-orm";
import {
  course,
  courseBranch,
  courseFee,
  enrolment,
  type BillingUnit,
  type EnrolmentStatus,
  type Tx,
} from "@/db";

// Slice A read functions that touch restricted money. Callers pass the transaction from
// withTenant(); row-level security decides what comes back (ADR 0006 §2):
// - course_fee and enrolment_price are readable only where app_can_read_tuition(branch_id) is
//   true (owner, branch manager, accountant, sales, in their branches), so teacher and HR
//   contexts get no fee and no agreed price, whatever the caller asks for.
// - enrolment itself holds no money and is readable by every staff role in its branches.

export type CourseListItem = {
  id: string;
  name: string;
  level: string | null;
  billingUnit: BillingUnit;
  sessionCount: number | null;
  monthCount: number | null;
  sessionMinutes: number;
  status: string;
  /** Fee at this branch in whole VND. null when the context may not see tuition (or none is set). */
  feeVnd: number | null;
};

/**
 * Courses offered at a branch. Every staff role may list them; only tuition roles with access
 * to the branch get the fee.
 */
export async function listCourses(
  tx: Tx,
  branchId: string,
): Promise<CourseListItem[]> {
  return tx
    .select({
      id: course.id,
      name: course.name,
      level: course.level,
      billingUnit: course.billingUnit,
      sessionCount: course.sessionCount,
      monthCount: course.monthCount,
      sessionMinutes: course.sessionMinutes,
      status: course.status,
      feeVnd: courseFee.feeVnd,
    })
    .from(course)
    .innerJoin(
      courseBranch,
      and(
        eq(courseBranch.tenantId, course.tenantId),
        eq(courseBranch.courseId, course.id),
        eq(courseBranch.branchId, branchId),
      ),
    )
    .leftJoin(
      courseFee,
      and(
        eq(courseFee.tenantId, courseBranch.tenantId),
        eq(courseFee.courseId, courseBranch.courseId),
        eq(courseFee.branchId, courseBranch.branchId),
      ),
    )
    .orderBy(asc(course.name));
}

export type StudentEnrolment = {
  id: string;
  branchId: string;
  courseId: string;
  startDate: string;
  sessionsPurchased: number | null;
  /** Current agreed price (highest revision). null when the context may not see tuition. */
  agreedPriceVnd: number | null;
  status: EnrolmentStatus;
  salespersonUserId: string | null;
  version: number;
};

/**
 * A student's enrolments in the context's branches. Every staff role gets the rows; the agreed
 * price is null unless the context may read tuition for the enrolment's branch.
 */
export async function listStudentEnrolments(
  tx: Tx,
  studentId: string,
): Promise<StudentEnrolment[]> {
  return tx
    .select({
      id: enrolment.id,
      branchId: enrolment.branchId,
      courseId: enrolment.courseId,
      startDate: enrolment.startDate,
      sessionsPurchased: enrolment.sessionsPurchased,
      // Correlated on purpose with qualified names: drizzle renders columns unqualified here.
      agreedPriceVnd: sql<number | null>`(
        select p.agreed_price_vnd from enrolment_price p
        where p.tenant_id = "enrolment"."tenant_id" and p.enrolment_id = "enrolment"."id"
        order by p.revision desc limit 1)`.mapWith(Number),
      status: enrolment.status,
      salespersonUserId: enrolment.salespersonUserId,
      version: enrolment.version,
    })
    .from(enrolment)
    .where(eq(enrolment.studentId, studentId))
    .orderBy(asc(enrolment.startDate));
}

/** Whether the current context may see tuition at a branch, as the database decides it. */
export async function contextCanSeeTuition(
  tx: Tx,
  branchId: string,
): Promise<boolean> {
  const [r] = await tx.execute<{ ok: boolean }>(
    sql`select app_can_read_tuition(${branchId}::uuid) as ok`,
  );
  return r.ok === true;
}
