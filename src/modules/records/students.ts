import "server-only";
import { escapeLike } from "@/lib/sql/like";
import { and, asc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import {
  CONSENT_SCOPES,
  branch,
  consentRecord,
  course,
  enrolment,
  guardian,
  refund,
  transfer,
  student,
  studentGuardian,
  type ConsentScope,
  type EnrolmentStatus,
  type GuardianRelationship,
  type MessageRecipient,
  type StudentStatus,
  type Tx,
} from "@/db";
import type { PausePeriod } from "./pause-model";
import { readPausePeriods } from "./pauses";
import { listStudentEnrolments } from "./read";
import {
  encodeStudentCursor,
  parseStudentSearch,
  STUDENT_PAGE_SIZE,
  type StudentCursor,
} from "./student-list-params";

// Slice A student list and profile reads (issue #32). Callers are entry points that already
// ran requireStaff() and can(read, students) and pass the transaction from withTenant(); RLS
// limits every row to the context's tenant and branches (ADR 0006), so a student of another
// branch or tenant is simply not found.

export type StudentListItem = {
  id: string;
  fullName: string;
  studentCode: string;
  dateOfBirth: string | null;
  /** Normalised phone of the primary contact (or of the first linked parent when none is primary). */
  parentPhone: string | null;
  status: StudentStatus;
  branchId: string;
  branchName: string;
};

export type StudentListFilter = {
  /** Branches to list: already checked against the session (a subset of its branches). */
  branchIds: readonly string[];
  q: string | null;
  status: StudentStatus | null;
  courseId: string | null;
  cursor: StudentCursor | null;
};

export type StudentListPage = {
  items: StudentListItem[];
  nextCursor: string | null;
};

// Sort key: lower(full_name), id (index student_tenant_name_idx; full_name is NOT NULL).
const sortName = sql<string>`lower(${student.fullName})`;

/** One page of students, sorted by name (keyset, ADR 0007). */
export async function listStudents(
  tx: Tx,
  f: StudentListFilter,
): Promise<StudentListPage> {
  if (f.branchIds.length === 0) return { items: [], nextCursor: null };
  const where: SQL[] = [inArray(student.branchId, [...f.branchIds])];
  // Merged duplicates (#171) are archived: the list shows them only when asked for by status.
  where.push(f.status ? eq(student.status, f.status) : ne(student.status, "merged"));
  if (f.courseId) {
    where.push(sql`exists (select 1 from ${enrolment} e
      where e.tenant_id = ${student.tenantId} and e.student_id = ${student.id} and e.course_id = ${f.courseId})`);
  }
  if (f.q) where.push(searchCondition(f.q));
  if (f.cursor)
    where.push(
      sql`(${sortName}, ${student.id}) > (${f.cursor.name}, ${f.cursor.id}::uuid)`,
    );

  const rows = await tx
    .select({
      id: student.id,
      fullName: student.fullName,
      studentCode: student.studentCode,
      dateOfBirth: student.dateOfBirth,
      status: student.status,
      branchId: student.branchId,
      branchName: branch.name,
      sortName,
      parentPhone: sql<string | null>`(
        select g.phone from student_guardian sg
          join guardian g on g.tenant_id = sg.tenant_id and g.id = sg.guardian_id
         where sg.tenant_id = ${student.tenantId} and sg.student_id = ${student.id}
         order by sg.is_primary desc, sg.created_at, g.id limit 1)`,
    })
    .from(student)
    .innerJoin(
      branch,
      and(
        eq(branch.tenantId, student.tenantId),
        eq(branch.id, student.branchId),
      ),
    )
    .where(and(...where))
    .orderBy(asc(sortName), asc(student.id))
    .limit(STUDENT_PAGE_SIZE + 1);

  const more = rows.length > STUDENT_PAGE_SIZE;
  const page = more ? rows.slice(0, STUDENT_PAGE_SIZE) : rows;
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      id: r.id,
      fullName: r.fullName,
      studentCode: r.studentCode,
      dateOfBirth: r.dateOfBirth,
      parentPhone: r.parentPhone,
      status: r.status,
      branchId: r.branchId,
      branchName: r.branchName,
    })),
    nextCursor:
      more && last
        ? encodeStudentCursor({ name: last.sortName, id: last.id })
        : null,
  };
}

/**
 * AC2: name (accent- and case-insensitive, partial, app_fold_text from 0014), student code
 * (partial, case-insensitive), and, for a term written like a phone number, any linked
 * parent's phone or the student's own phone (partial on the normalised digits). Guardians are
 * visible only through students the caller can see (RLS), which are the ones listed anyway.
 */
function searchCondition(q: string): SQL {
  const { text, phoneDigits } = parseStudentSearch(q);
  const like = `%${escapeLike(text)}%`;
  const parts: SQL[] = [
    sql`app_fold_text(${student.fullName}) like app_fold_text(${like})`,
    sql`lower(${student.studentCode}) like lower(${like})`,
  ];
  if (phoneDigits) {
    const phoneLike = `%${escapeLike(phoneDigits)}%`;
    parts.push(sql`${student.phone} like ${phoneLike}`);
    parts.push(sql`exists (select 1 from student_guardian sg
      join guardian g on g.tenant_id = sg.tenant_id and g.id = sg.guardian_id
      where sg.tenant_id = ${student.tenantId} and sg.student_id = ${student.id} and g.phone like ${phoneLike})`);
  }
  return sql`(${sql.join(parts, sql` or `)})`;
}

/** Courses for the list's course filter: every course of the tenant (course names are not restricted). */
export async function listCourseOptions(
  tx: Tx,
): Promise<{ id: string; name: string }[]> {
  return tx
    .select({ id: course.id, name: course.name })
    .from(course)
    .orderBy(asc(course.name));
}

export type ProfileGuardian = {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  relationship: GuardianRelationship;
  isPrimary: boolean;
};

export type ProfileSibling = {
  id: string;
  fullName: string;
  studentCode: string;
  branchName: string;
};

export type ProfileEnrolment = {
  id: string;
  courseName: string;
  branchName: string;
  startDate: string;
  status: EnrolmentStatus;
  sessionsPurchased: number | null;
  /** How a finished enrolment ended, from the transfer or approved refund record (shown as "Đã chuyển" / "Đã hoàn học phí"); null otherwise. Follows the caller's row-level security. */
  endedBy: "transfer" | "refund" | null;
  /** The dates of the active pauses (#123, defaults row 138): every staff role sees that an enrolment is paused, never the reason. */
  pauses: PausePeriod[];
  /** Present only when the caller may see tuition at the enrolment's branch (AC5). */
  agreedPriceVnd?: number | null;
};

export type ProfileConsent = {
  scope: ConsentScope;
  /** Latest decision for the scope, or null for "not yet recorded". */
  decision: "granted" | "withdrawn" | null;
  occurredAt: Date | null;
  /** Where the latest decision came from; null while nothing is recorded. */
  source: "staff" | "portal" | "zalo" | null;
  /** Who decided: a portal row with a guardian is a parent, one without is the student, a staff row is staff. */
  decidedBy: "parent" | "student" | "staff" | null;
  /** Staff rows only: why staff recorded the decision (#175). */
  note: string | null;
};

export type StudentProfile = {
  id: string;
  fullName: string;
  studentCode: string;
  status: StudentStatus;
  dateOfBirth: string | null;
  school: string | null;
  grade: string | null;
  level: string | null;
  learningGoal: string | null;
  leadSource: string | null;
  phone: string | null;
  messageRecipient: MessageRecipient;
  branchId: string;
  branchName: string;
  guardians: ProfileGuardian[];
  siblings: ProfileSibling[];
  enrolments: ProfileEnrolment[];
  consent: ProfileConsent[];
};

/**
 * A student's profile, or null when the student does not exist or is outside the context's
 * branches or tenant (RLS hides it; the page answers 404 either way, AC6). `canSeeTuition`
 * is the caller's can(read, tuition, branch) answer: without it, enrolments carry no price
 * field at all (AC5); RLS on enrolment_price also returns no price to roles without tuition.
 */
export async function getStudentProfile(
  tx: Tx,
  studentId: string,
  canSeeTuition: (branchId: string) => boolean,
): Promise<StudentProfile | null> {
  const [s] = await tx
    .select({
      id: student.id,
      fullName: student.fullName,
      studentCode: student.studentCode,
      status: student.status,
      dateOfBirth: student.dateOfBirth,
      school: student.school,
      grade: student.grade,
      level: student.level,
      learningGoal: student.learningGoal,
      leadSource: student.leadSource,
      phone: student.phone,
      messageRecipient: student.messageRecipient,
      branchId: student.branchId,
      branchName: branch.name,
    })
    .from(student)
    .innerJoin(
      branch,
      and(
        eq(branch.tenantId, student.tenantId),
        eq(branch.id, student.branchId),
      ),
    )
    .where(eq(student.id, studentId));
  if (!s) return null;

  const guardians = await tx
    .select({
      id: guardian.id,
      fullName: guardian.fullName,
      // A linked parent always has a phone (NULL only on a merged parent, which has no links; #171).
      phone: sql<string>`${guardian.phone}`,
      email: guardian.email,
      relationship: studentGuardian.relationship,
      isPrimary: studentGuardian.isPrimary,
    })
    .from(studentGuardian)
    .innerJoin(
      guardian,
      and(
        eq(guardian.tenantId, studentGuardian.tenantId),
        eq(guardian.id, studentGuardian.guardianId),
      ),
    )
    .where(eq(studentGuardian.studentId, studentId))
    .orderBy(
      sql`${studentGuardian.isPrimary} desc`,
      asc(studentGuardian.createdAt),
      asc(guardian.id),
    );

  // Siblings: other students linked to any of these guardians, among the students the caller
  // can see (a sibling at a branch outside the caller's branches is not shown).
  const siblings =
    guardians.length === 0
      ? []
      : await tx
          .selectDistinct({
            id: student.id,
            fullName: student.fullName,
            studentCode: student.studentCode,
            branchName: branch.name,
          })
          .from(studentGuardian)
          .innerJoin(
            student,
            and(
              eq(student.tenantId, studentGuardian.tenantId),
              eq(student.id, studentGuardian.studentId),
            ),
          )
          .innerJoin(
            branch,
            and(
              eq(branch.tenantId, student.tenantId),
              eq(branch.id, student.branchId),
            ),
          )
          .where(
            and(
              inArray(
                studentGuardian.guardianId,
                guardians.map((g) => g.id),
              ),
              sql`${student.id} <> ${studentId}`,
            ),
          )
          .orderBy(asc(student.fullName), asc(student.id));

  const enrolmentRows = await listStudentEnrolments(tx, studentId);
  const courseIds = [...new Set(enrolmentRows.map((e) => e.courseId))];
  const branchIds = [...new Set(enrolmentRows.map((e) => e.branchId))];
  const [courses, branches] =
    enrolmentRows.length === 0
      ? [[], []]
      : await Promise.all([
          tx
            .select({ id: course.id, name: course.name })
            .from(course)
            .where(inArray(course.id, courseIds)),
          tx
            .select({ id: branch.id, name: branch.name })
            .from(branch)
            .where(inArray(branch.id, branchIds)),
        ]);
  const courseName = new Map(courses.map((c) => [c.id, c.name]));
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const endedIds = enrolmentRows.filter((e) => e.status !== "active").map((e) => e.id);
  const [transferred, refunded] =
    endedIds.length === 0
      ? [[], []]
      : await Promise.all([
          tx.select({ id: transfer.fromEnrolmentId }).from(transfer).where(inArray(transfer.fromEnrolmentId, endedIds)),
          tx
            .select({ id: refund.enrolmentId })
            .from(refund)
            .where(and(inArray(refund.enrolmentId, endedIds), eq(refund.status, "approved"), eq(refund.endsEnrolment, true))),
        ]);
  const transferredIds = new Set(transferred.map((r) => r.id));
  const refundedIds = new Set(refunded.map((r) => r.id));
  const pausePeriods = await readPausePeriods(
    tx,
    enrolmentRows.filter((e) => e.status === "active").map((e) => e.id),
  );
  const enrolments: ProfileEnrolment[] = enrolmentRows.map((e) => {
    const item: ProfileEnrolment = {
      id: e.id,
      courseName: courseName.get(e.courseId) ?? "",
      branchName: branchName.get(e.branchId) ?? "",
      startDate: e.startDate,
      status: e.status,
      sessionsPurchased: e.sessionsPurchased,
      endedBy: transferredIds.has(e.id) ? "transfer" : refundedIds.has(e.id) ? "refund" : null,
      pauses: pausePeriods.get(e.id) ?? [],
    };
    if (canSeeTuition(e.branchId)) item.agreedPriceVnd = e.agreedPriceVnd;
    return item;
  });

  // Latest decision per scope (append-only history, index consent_record_tenant_student_scope_idx).
  const latest = await tx
    .selectDistinctOn([consentRecord.scope], {
      scope: consentRecord.scope,
      decision: consentRecord.decision,
      occurredAt: consentRecord.occurredAt,
      source: consentRecord.source,
      guardianId: consentRecord.guardianId,
      note: consentRecord.note,
    })
    .from(consentRecord)
    .where(eq(consentRecord.studentId, studentId))
    .orderBy(
      consentRecord.scope,
      sql`${consentRecord.occurredAt} desc`,
      sql`${consentRecord.id} desc`,
    );
  const byScope = new Map(latest.map((c) => [c.scope, c]));
  const consent = CONSENT_SCOPES.map((scope): ProfileConsent => {
    const c = byScope.get(scope);
    return {
      scope,
      decision: c ? (c.decision as "granted" | "withdrawn") : null,
      occurredAt: c?.occurredAt ?? null,
      source: c ? (c.source as "staff" | "portal" | "zalo") : null,
      decidedBy: !c ? null : c.source === "staff" ? "staff" : c.guardianId ? "parent" : "student",
      note: c?.note ?? null,
    };
  });

  return { ...s, guardians, siblings, enrolments, consent };
}
