// Catalog queries behind the tenant- and branch-isolation suite (issue #7). The suite discovers
// tables from the Postgres catalog instead of a hand-written list, so a table added by a later
// migration is checked automatically. The same functions run against a throwaway probe table
// (in a rolled-back transaction) to prove that a forgotten policy makes the suite fail.
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";

/** Platform tables that carry tenant_id but deliberately have no RLS (architecture.md). */
export const NO_RLS_ALLOWLIST = ["tenant_domain"];

/** Tenant tables on which the app role has no right at all: only definers of another login read them. */
export const NO_APP_ACCESS = ["support_view"]; // 0194 (#185, ADR 0027): the support login's functions

/**
 * Tables with a branch_id column whose rows every branch of the tenant may see, with the
 * reason. Any other table with branch_id must be branch-scoped (`tenant_branch_isolation`).
 * `branchCheckedWrites: true` means the reason relies on writes being limited to the user's
 * branches: the suite then proves that every write the app role may do (INSERT, UPDATE,
 * DELETE grants) is covered by a restrictive policy that calls a branch-checking function
 * on branch_id (branchCheckedWriteGaps below).
 */
export const TENANT_WIDE_BRANCH_TABLES: Record<string, { reason: string; branchCheckedWrites: boolean }> = {
  audit_log: {
    reason: "audit trail of the whole center; append-only, read by owner-level screens (architecture.md §2)",
    branchCheckedWrites: false,
  },
  user_branch: { reason: "user administration is tenant-level (architecture.md, tenant-level tables in v1)", branchCheckedWrites: false },
  course_branch: { reason: "course catalogue is shared by the center; writes are branch-checked (0006)", branchCheckedWrites: true },
  teacher_branch: {
    reason: "staff see where each teacher works (substitutes, clash checks); writes are branch-checked",
    branchCheckedWrites: true,
  },
  holiday: { reason: "a holiday with branch_id NULL applies to all branches; writes are branch-checked", branchCheckedWrites: true },
  teacher_busy_slot: { reason: "cross-branch clash projection, holds no personal data (0006 §3)", branchCheckedWrites: false },
  promotion_branch: {
    reason:
      "where a promotion applies, no figures; read center-wide by the promotion family so a branch " +
      "manager's draft rights can check every branch (0051, #75); writes are branch-checked",
    branchCheckedWrites: true,
  },
  record_merge: {
    reason:
      "merge log (0153, #171): a parent merge is tenant-level (branch_id NULL), so the permissive policy is the " +
      "tenant one; reads are narrowed by a restrictive policy (student merges to the reader's branches) and " +
      "the app role may only read (rows are written by the merge definers alone)",
    branchCheckedWrites: false,
  },
  owner_alert: {
    reason:
      "owner alerts (0155, #161): the approvals alert is center-level (branch_id NULL), so the permissive policy " +
      "is the tenant one; reads are narrowed by a restrictive policy (branch rows to the reader's branches, the " +
      "center row to the owner); only the system actor writes and writes are branch-checked (app_can_write_owner_alert)",
    branchCheckedWrites: true,
  },
};

/**
 * Permissive policies on branch-scoped tables that do not carry the branch predicate, each
 * with the exact shape it must keep and why it is safe. Permissive policies are OR-combined,
 * so any other tenant-only permissive policy would let a user read every branch.
 */
export const BRANCHLESS_PERMISSIVE_POLICIES: Record<
  string,
  {
    roles: string[];
    cmd: string;
    /** Parts the USING expression must contain; null = no USING (an INSERT policy). */
    qualIncludes: string[] | null;
    /** Parts the WITH CHECK expression must contain; null = no WITH CHECK (a SELECT policy). */
    withCheckIncludes: string[] | null;
    reason: string;
  }
> = {
  "student_leaving.student_leaving_writer_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(pg_trigger_depth() > 0)", "current_setting('app.student_leaving_writer'::text, true) = 'on'::text"],
    withCheckIncludes: null,
    reason:
      "students report (0077, #169): the definer trigger app_student_leaving_track closes or re-reasons a " +
      "student's open leaving at the branch they left from, after a branch transfer; applies only to " +
      "iem_owner, never to iem_app (the role is the boundary: the setting can be set by any session), and only " +
      "inside a trigger (pg_trigger_depth() > 0) while that function runs its UPDATEs (it turns the setting on around them)",
  },
  "student_leaving.student_leaving_writer_update": {
    roles: ["iem_owner"],
    cmd: "UPDATE",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(pg_trigger_depth() > 0)", "current_setting('app.student_leaving_writer'::text, true) = 'on'::text"],
    withCheckIncludes: ["(tenant_id = app_current_tenant_id())", "(pg_trigger_depth() > 0)", "current_setting('app.student_leaving_writer'::text, true) = 'on'::text"],
    reason:
      "students report (0077, #169): same as student_leaving_writer_read; the app role has no UPDATE grant " +
      "and the trigger only updates rows of the student the caller has just updated",
  },
  "student.student_portal_sign_in": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal sign-in (0009): applies only to the definer role iem_owner, never to the app role iem_app " +
      "(permissive policies are per role); read-only; and only in the anonymous context, which " +
      "app_current_actor_type() accepts only with no user, no role and an empty branch list, so no " +
      "staff session can ever match it",
  },
  "class.class_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal timetable (0015): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_classes / app_portal_student_sessions, which filter to the " +
      "account's linked students; never applies to iem_app or any staff context",
  },
  "class_session.class_session_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal timetable (0015): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_classes / app_portal_student_sessions, which filter to the " +
      "account's linked students; never applies to iem_app or any staff context",
  },
  "schedule_change.schedule_change_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal timetable marks (0133, #139): same shape as class_session_portal_read; read only by " +
      "the definer app_portal_session_changes, which filters to sessions of the account's linked " +
      "student; never applies to iem_app or any staff context",
  },
  "class_enrolment.class_enrolment_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal timetable (0015): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_classes / app_portal_student_sessions, which filter to the " +
      "account's linked students; never applies to iem_app or any staff context",
  },
  "lesson_report.lesson_report_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal lessons (0031): same shape as class_session_portal_read; read only by the definer " +
      "functions app_portal_student_lessons / app_portal_student_lesson / " +
      "app_portal_student_syllabus_progress, which filter to the account's linked students and the " +
      "roster; never applies to iem_app or any staff context",
  },
  "exercise.exercise_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal lessons (0031): same shape as class_session_portal_read; read only by the definer " +
      "functions app_portal_student_lessons / app_portal_student_lesson / " +
      "app_portal_student_syllabus_progress, which filter to the account's linked students and the " +
      "roster; never applies to iem_app or any staff context",
  },
  "attendance.attendance_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal lessons (0031): same shape as class_session_portal_read; read only by the definer " +
      "functions app_portal_student_lessons / app_portal_student_lesson / " +
      "app_portal_student_syllabus_progress, which filter to the account's linked students and the " +
      "roster; never applies to iem_app or any staff context",
  },
  "absence_report.absence_report_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal absence form (0037): same shape as class_session_portal_read; read only by the definer " +
      "app_portal_record_absence (a repeated submit) and the owner-role insert rule of message (the " +
      "report a confirmation answers); never applies to iem_app or any staff context",
  },
  "absence_report.absence_report_portal_insert": {
    roles: ["iem_owner"],
    cmd: "INSERT",
    qualIncludes: null,
    withCheckIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    reason:
      "portal absence form (0037): the anonymous actor has no branch; only the definer " +
      "app_portal_record_absence inserts in that context, and the restrictive absence_report_owner_insert " +
      "admits only a recorded portal report of an active account linked to the student; never applies to " +
      "iem_app or any staff context",
  },
  "message.message_portal_insert": {
    roles: ["iem_owner"],
    cmd: "INSERT",
    qualIncludes: null,
    withCheckIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    reason:
      "portal absence form (0037): the confirmation of a portal report; only the definer " +
      "app_portal_record_absence inserts in that context, and the restrictive message_owner_insert admits " +
      "only a queued absence_confirmation of a portal report to its reporter; never applies to iem_app or " +
      "any staff context",
  },
  "room.room_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal timetable (0015): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_classes / app_portal_student_sessions, which filter to the " +
      "account's linked students; never applies to iem_app or any staff context",
  },
  "enrolment.enrolment_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "enrolment_price.enrolment_price_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "payment.payment_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "payment_schedule.payment_schedule_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "makeup_credit.makeup_credit_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal attendance (0085, #133): same shape as attendance_portal_read; read only by the definer " +
      "functions app_portal_student_makeup_credits / app_portal_student_attendance / " +
      "app_portal_student_sessions, which filter to the account's linked students and return no " +
      "exception reason, staff name or money; never applies to iem_app or any staff context",
  },
  "assessment.assessment_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal results (0116, #173 for #174): same shape as lesson_report_portal_read; read only by the " +
      "definer app_portal_student_assessments, which filters to the account's linked students, returns class " +
      "tests only (never a placement) and never who entered a result; assessment_owner_select admits the " +
      "anonymous actor only for this; never applies to iem_app or any staff context",
  },
  "pause.pause_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal pause effects (0054, #123): same shape as enrolment_portal_read; read only by the portal " +
      "definers that skip paused days (app_portal_student_sessions, app_portal_absence_sessions through " +
      "app_absence_sessions, app_enrolment_paused_on), which return no pause row or reason; never applies to iem_app",
  },
  "receipt.receipt_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "refund.refund_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "leave_request_part.leave_request_part_reader": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(current_setting('app.leave_request_reader'::text, true) = 'on'::text)"],
    withCheckIncludes: null,
    reason:
      "leave (0086, #76; spec 04: HR of the home branch sees the whole request and every decision): every " +
      "part of one request, read only by the definers app_leave_request_parts (for the teacher, the owner " +
      "and HR of the home branch) and leave_request_busy_sync (a withdrawal by one of them), which turn " +
      "app.leave_request_reader on around that one query and put it back; applies only to iem_owner, never " +
      "to iem_app (the role is the boundary: the setting can be set by any session)",
  },
  "teacher_availability.teacher_availability_reader": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(current_setting('app.availability_reader'::text, true) = 'on'::text)"],
    withCheckIncludes: null,
    reason:
      "availability (0105, #103 AC2): a teacher's `available` ranges at the other branches, read only by " +
      "the definer app_teacher_availability_elsewhere (for app_can_write_availability callers: the teacher, " +
      "the owner, HR and branch managers of the branch being saved), which turns app.availability_reader on " +
      "around that one query and puts it back; returns times and dates only, the branch only when the caller " +
      "holds it; and the definer app_substitute_availability (0115, #106 AC1: the owner and managers of a " +
      "session's branch, the candidates' rows valid on the session's day with a same-branch flag instead of " +
      "the branch, same marker discipline); applies only to iem_owner, never to iem_app (the role is the boundary)",
  },
  "leave_request_part.leave_request_part_submit_insert": {
    roles: ["iem_owner"],
    cmd: "INSERT",
    qualIncludes: null,
    withCheckIncludes: ["(tenant_id = app_current_tenant_id())"],
    reason:
      "leave (0086, #76): the parts written by the definer app_leave_request_submit(), which creates one " +
      "part per branch where the teacher has sessions, also at branches the caller (the teacher or HR of " +
      "the home branch) does not hold; applies only to iem_owner, and the app role has no INSERT grant",
  },
  "transfer_amount.transfer_amount_portal_read": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(app_current_actor_type() = 'anonymous'::text)"],
    withCheckIncludes: null,
    reason:
      "portal tuition (0050, #114): same shape as student_portal_sign_in; read only by the definer " +
      "functions app_portal_student_tuition / _instalments / _payments, which filter to the account's " +
      "linked students (and, for a student account, to portal.students_see_payments); the tuition " +
      "family's restrictive owner policy admits the anonymous actor only for this; never applies to iem_app",
  },
  "pay_statement.pay_statement_own_select": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: ["(tenant_id = app_current_tenant_id())", "(status = 'approved'::text)", "app_can_read_own_pay(teacher_id)"],
    withCheckIncludes: null,
    reason:
      "teacher pay (0087, #116, defaults row 210): applies only to the definer role iem_owner, never to iem_app; " +
      "read only by app_my_pay_statements / app_my_pay_statement_lines, which return the caller's own APPROVED " +
      "statements also at branches no longer in their list (architecture.md §5); app_can_read_own_pay is true only " +
      "for the teacher role and the active profile linked to the login (app_current_teacher_id()), so no other " +
      "role and no other teacher's row ever matches",
  },
  "pay_statement_line.pay_statement_line_own_select": {
    roles: ["iem_owner"],
    cmd: "SELECT",
    qualIncludes: [
      "(tenant_id = app_current_tenant_id())",
      "app_can_read_own_pay(teacher_id)",
      "(s.status = 'approved'::text)",
    ],
    withCheckIncludes: null,
    reason:
      "teacher pay (0087, #116, defaults row 210): the lines of pay_statement_own_select's statements (own " +
      "teacher, statement approved, any branch of the center); iem_owner only, read only by app_my_pay_statement_lines",
  },
};

type Conn = Db | Tx;

async function rows<T>(db: Conn, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/** Tables with RLS-protected tenant data: every public table with tenant_id, plus `tenant`. */
export async function listTenantTables(db: Conn): Promise<string[]> {
  const r = await rows<{ table_name: string }>(
    db,
    sql`select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'tenant_id'
        order by table_name`,
  );
  return ["tenant", ...r.map((x) => x.table_name).filter((t) => !NO_RLS_ALLOWLIST.includes(t))];
}

/** Ordinary tables in public whose row-level security is not both enabled and forced. */
export async function tablesWithoutForcedRls(db: Conn): Promise<string[]> {
  const r = await rows<{ relname: string }>(
    db,
    sql`select relname from pg_class
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
          and not (relrowsecurity and relforcerowsecurity)
        order by relname`,
  );
  return r.map((x) => x.relname);
}

/** Tenant-owned tables (tenant_id) that are missing forced RLS: must always be empty. */
export async function tenantTablesWithoutForcedRls(db: Conn): Promise<string[]> {
  const [tenantTables, unforced] = await Promise.all([listTenantTables(db), tablesWithoutForcedRls(db)]);
  return tenantTables.filter((t) => unforced.includes(t));
}

/** Tables (other than `tenant`) that carry both tenant_id and branch_id. */
export async function tablesWithBranchColumn(db: Conn): Promise<string[]> {
  const r = await rows<{ table_name: string }>(
    db,
    sql`select b.table_name from information_schema.columns b
        join information_schema.columns t
          on t.table_schema = b.table_schema and t.table_name = b.table_name and t.column_name = 'tenant_id'
        where b.table_schema = 'public' and b.column_name = 'branch_id'
        order by b.table_name`,
  );
  return r.map((x) => x.table_name);
}

export type PolicyRow = {
  tablename: string;
  policyname: string;
  roles: string[];
  cmd: string;
  qual: string | null;
  with_check: string | null;
};

const TENANT_PREDICATE = "tenant_id = app_current_tenant_id()";
const BRANCH_PREDICATE = "app_branch_allowed(branch_id)";

/** Removes parentheses that enclose the whole expression, as often as they do. */
function stripOuterParens(expr: string): string {
  let e = expr.trim();
  for (;;) {
    if (!e.startsWith("(") || !e.endsWith(")")) return e;
    let depth = 0;
    let quoted = false;
    let enclosesAll = true;
    for (let i = 0; i < e.length; i++) {
      const c = e[i];
      if (c === "'") quoted = !quoted;
      if (quoted) continue;
      if (c === "(") depth++;
      if (c === ")") depth--;
      if (depth === 0 && i < e.length - 1) {
        enclosesAll = false;
        break;
      }
    }
    if (!enclosesAll) return e;
    e = e.slice(1, -1).trim();
  }
}

/**
 * The top-level AND operands of a policy expression as Postgres deparses it in pg_policies
 * (`((a) AND b)`), each without its outer parentheses; nested ANDs are flattened. An expression whose top level is an OR
 * (or anything else) comes back as one operand. Parentheses inside string literals are skipped.
 */
export function topLevelConjuncts(expr: string): string[] {
  const e = stripOuterParens(expr);
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (c === "'") quoted = !quoted;
    if (quoted) continue;
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && e.startsWith(" AND ", i)) {
      parts.push(e.slice(start, i));
      start = i + 5;
      i += 4;
    }
  }
  parts.push(e.slice(start));
  // `(a AND b) AND c` is the same conjunction as `a AND b AND c`.
  return parts.length === 1 ? [e] : parts.flatMap((p) => topLevelConjuncts(p));
}

/**
 * Whether a USING or WITH CHECK expression requires both the tenant and the branch: each must
 * be its own operand of the top-level AND, so `tenant check OR branch check` (or a predicate
 * buried under an OR) does not count. Null (no WITH CHECK) falls back to USING.
 */
export function carriesBranch(expr: string | null): boolean {
  if (expr === null) return true;
  const conjuncts = topLevelConjuncts(expr);
  return conjuncts.includes(TENANT_PREDICATE) && conjuncts.includes(BRANCH_PREDICATE);
}

/** Permissive policies of public tables. */
async function permissivePolicies(db: Conn): Promise<PolicyRow[]> {
  return rows<PolicyRow>(
    db,
    sql`select tablename::text, policyname::text, roles::text[] as roles, cmd, qual, with_check from pg_policies
        where schemaname = 'public' and permissive = 'PERMISSIVE'
        order by tablename, policyname`,
  );
}

/** An expression is absent when no parts are documented, else present and containing each part. */
function matchesParts(expr: string | null, parts: string[] | null): boolean {
  if (parts === null) return expr === null;
  return expr !== null && parts.length > 0 && parts.every((part) => expr.includes(part));
}

/** Whether an allowlisted branchless policy still has exactly its documented shape. */
function matchesAllowlist(p: PolicyRow): boolean {
  const allowed = BRANCHLESS_PERMISSIVE_POLICIES[`${p.tablename}.${p.policyname}`];
  if (!allowed) return false;
  return (
    JSON.stringify([...p.roles].sort()) === JSON.stringify([...allowed.roles].sort()) &&
    p.cmd === allowed.cmd &&
    matchesParts(p.qual, allowed.qualIncludes) &&
    matchesParts(p.with_check, allowed.withCheckIncludes)
  );
}

/**
 * Permissive policies (`table.policy`) on tables with branch_id (tenant-wide allowlist aside)
 * whose USING or WITH CHECK lacks the tenant and branch predicates and that are not in
 * BRANCHLESS_PERMISSIVE_POLICIES with their documented shape. Must always be empty.
 */
export async function leakyBranchPolicies(db: Conn): Promise<string[]> {
  const [withBranch, policies] = await Promise.all([tablesWithBranchColumn(db), permissivePolicies(db)]);
  return policies
    .filter((p) => withBranch.includes(p.tablename) && !Object.hasOwn(TENANT_WIDE_BRANCH_TABLES, p.tablename))
    .filter((p) => !(carriesBranch(p.qual) && carriesBranch(p.with_check)) && !matchesAllowlist(p))
    .map((p) => `${p.tablename}.${p.policyname}`);
}

/** Allowlisted branchless policies that no longer exist or changed shape (stale allowlist). */
export async function staleBranchlessAllowlist(db: Conn): Promise<string[]> {
  const policies = await permissivePolicies(db);
  return Object.keys(BRANCHLESS_PERMISSIVE_POLICIES).filter(
    (key) => !policies.some((p) => `${p.tablename}.${p.policyname}` === key && matchesAllowlist(p)),
  );
}

/**
 * Branch-scoped tables: at least one permissive policy checks both the tenant and
 * app_branch_allowed(branch_id) (the `tenant_branch_isolation` template, architecture.md §2),
 * and every other permissive policy does too in USING and WITH CHECK (they are OR-combined),
 * apart from the documented BRANCHLESS_PERMISSIVE_POLICIES.
 */
export async function branchScopedTables(db: Conn): Promise<string[]> {
  const policies = await permissivePolicies(db);
  const tables = [...new Set(policies.map((p) => p.tablename))];
  return tables
    .filter((t) => {
      const own = policies.filter((p) => p.tablename === t);
      const branchPolicies = own.filter((p) => p.qual !== null && carriesBranch(p.qual) && carriesBranch(p.with_check));
      const others = own.filter((p) => !branchPolicies.includes(p) && !matchesAllowlist(p));
      return branchPolicies.length > 0 && others.length === 0;
    })
    .sort();
}

/**
 * Tables with branch_id that are neither branch-scoped nor in TENANT_WIDE_BRANCH_TABLES:
 * must always be empty. A new table that forgets the branch policy, or adds a permissive
 * policy without it, shows up here.
 */
export async function branchTablesWithoutBranchPolicy(db: Conn): Promise<string[]> {
  const [withBranch, scoped] = await Promise.all([tablesWithBranchColumn(db), branchScopedTables(db)]);
  return withBranch.filter((t) => !scoped.includes(t) && !Object.hasOwn(TENANT_WIDE_BRANCH_TABLES, t));
}

/**
 * Functions that check the branch list: app_branch_allowed itself and every public function
 * whose body calls it (e.g. app_can_write_holiday, app_can_manage_teacher).
 */
async function branchCheckingFunctions(db: Conn): Promise<string[]> {
  const r = await rows<{ proname: string }>(
    db,
    sql`select proname::text from pg_proc
        where pronamespace = 'public'::regnamespace
          and (proname = 'app_branch_allowed' or prosrc like '%app_branch_allowed(%')`,
  );
  return r.map((x) => x.proname);
}

/**
 * For tenant-wide tables whose reason says writes are branch-checked: each write the app role
 * is granted (INSERT, UPDATE, DELETE) that no restrictive policy limits with a branch-checking
 * function called on branch_id, as `table.COMMAND`. Must always be empty.
 */
export async function branchCheckedWriteGaps(db: Conn, appRole = "iem_app"): Promise<string[]> {
  const fns = await branchCheckingFunctions(db);
  // The branch check must be its own operand of the top-level AND: `check OR true` does not count.
  const checks = (expr: string | null) =>
    expr !== null && topLevelConjuncts(expr).some((c) => fns.some((f) => new RegExp(`^${f}\\(branch_id(, [^()]*)?\\)$`).test(c)));
  const gaps: string[] = [];
  for (const [table, entry] of Object.entries(TENANT_WIDE_BRANCH_TABLES)) {
    if (!entry.branchCheckedWrites) continue;
    const grants = await rows<{ privilege_type: string }>(
      db,
      sql`select privilege_type from information_schema.role_table_grants
          where table_schema = 'public' and table_name = ${table} and grantee = ${appRole}
            and privilege_type in ('INSERT', 'UPDATE', 'DELETE')`,
    );
    const restrictive = await rows<{ cmd: string; roles: string[]; qual: string | null; with_check: string | null }>(
      db,
      sql`select cmd, roles::text[] as roles, qual, with_check from pg_policies
          where schemaname = 'public' and tablename = ${table} and permissive = 'RESTRICTIVE'`,
    );
    for (const { privilege_type: cmd } of grants) {
      const covered = restrictive.some(
        (p) =>
          (p.cmd === cmd || p.cmd === "ALL") &&
          (p.roles.includes("public") || p.roles.includes(appRole)) &&
          // INSERT is checked by WITH CHECK, DELETE by USING, UPDATE needs both.
          (cmd === "INSERT" ? checks(p.with_check) : cmd === "DELETE" ? checks(p.qual) : checks(p.qual) && checks(p.with_check)),
      );
      if (!covered) gaps.push(`${table}.${cmd}`);
    }
  }
  return gaps;
}
