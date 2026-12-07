import { and, asc, eq, sql } from "drizzle-orm";
import { course, courseFee, enrolment, type BillingUnit, type EnrolmentStatus, type Tx } from "@/db";

// Slice A read functions that touch restricted money columns. Callers pass the transaction
// from withTenant(); row-level security decides what comes back:
// - course_fee and enrolment are readable only where app_can_see_tuition() is true
//   (owner, branch manager, accountant, sales), so teacher and HR contexts get no fee and no
//   enrolments, whatever the caller asks for.
// - enrolment is also limited to the context's branches.

export type CourseListItem = {
  id: string;
  name: string;
  level: string | null;
  billingUnit: BillingUnit;
  sessionCount: number | null;
  monthCount: number | null;
  sessionMinutes: number;
  status: string;
  /** Current fee in whole VND. null when the context may not see tuition (or no fee is set). */
  feeVnd: number | null;
};

/** The course catalogue. Every staff role may list courses; only tuition roles get the fee. */
export async function listCourses(tx: Tx): Promise<CourseListItem[]> {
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
    .leftJoin(
      courseFee,
      and(eq(courseFee.tenantId, course.tenantId), eq(courseFee.courseId, course.id)),
    )
    .orderBy(asc(course.name));
}

export type StudentEnrolment = {
  id: string;
  branchId: string;
  courseId: string;
  startDate: string;
  sessionsPurchased: number | null;
  agreedPriceVnd: number;
  status: EnrolmentStatus;
  salespersonUserId: string | null;
};

/**
 * A student's enrolments in the context's branches. Empty for contexts without tuition rights
 * (the whole enrolment table is restricted, ADR 0006 §2).
 */
export async function listStudentEnrolments(tx: Tx, studentId: string): Promise<StudentEnrolment[]> {
  return tx
    .select({
      id: enrolment.id,
      branchId: enrolment.branchId,
      courseId: enrolment.courseId,
      startDate: enrolment.startDate,
      sessionsPurchased: enrolment.sessionsPurchased,
      agreedPriceVnd: enrolment.agreedPriceVnd,
      status: enrolment.status,
      salespersonUserId: enrolment.salespersonUserId,
    })
    .from(enrolment)
    .where(eq(enrolment.studentId, studentId))
    .orderBy(asc(enrolment.startDate));
}

/** Whether the current context may see tuition, as the database decides it. */
export async function contextCanSeeTuition(tx: Tx): Promise<boolean> {
  const [r] = await tx.execute<{ ok: boolean }>(sql`select app_can_see_tuition() as ok`);
  return r.ok === true;
}
