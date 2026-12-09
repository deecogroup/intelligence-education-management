import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { FollowUpTaskKind, FollowUpTaskStatus, Tx } from "@/db";
import {
  encodeOverdueCursor,
  encodeTaskCursor,
  OVERDUE_BUCKET_RANGE,
  OVERDUE_MAX_PAGE,
  OVERDUE_PAGE_SIZE,
  type OverdueCursor,
  type OverdueFilter,
  type TaskCursor,
  type TaskFilter,
} from "./overdue-params";
import type { OverdueFigure } from "./earned-outstanding-model";
export { syncOverdueFollowUps, type SyncChange, type SyncedTask } from "./overdue-sync";

// Slice A overdue contract (issue #118, migration 0050; architecture.md §4 "Migrated: refunds,
// transfers, pauses and follow-up tasks"). Thin wrappers over the database's overdue readers and
// the one sync definer; the rules are not restated here:
// - an instalment is overdue when it is not covered and due date + payments.overdue_grace_days is
//   before today in the tenant time zone (app_tuition_overdue_rows);
// - tasks are opened and closed only by app_follow_up_overdue_sync (the daily job as `system`, or
//   an owner, branch manager or accountant for their branches);
// - follow_up_task policies: tuition roles of the branch, sales only tasks assigned to them. The
//   overdue list applies the same limit to sales through a task check, so a salesperson never
//   sees a family that is not theirs.
// Callers are entry points that ran requireStaff() and authorize(read, tuition); they pass the
// transaction from withTenant(). HR, teachers, portal and anonymous contexts get no rows.

const num = (v: string | null) => (v === null ? null : Number(v));

const uuidArray = (values: readonly string[]): SQL =>
  sql`array[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::uuid[]`;

export type TuitionOverdue = {
  enrolmentId: string;
  overdueVnd: number;
  /** Due date (`YYYY-MM-DD`) of the oldest unpaid instalment. */
  overdueSince: string;
  daysOverdue: number;
  instalmentCount: number;
};

/** Overdue figures of up to 1000 enrolments (app_tuition_overdue as of today); enrolments not overdue are absent. */
export async function getTuitionOverdue(tx: Tx, enrolmentIds: readonly string[]): Promise<Map<string, TuitionOverdue>> {
  const out = new Map<string, TuitionOverdue>();
  if (enrolmentIds.length === 0) return out;
  const rows = (await tx.execute(
    sql`select enrolment_id, overdue_vnd, overdue_since::text as overdue_since, days_overdue, instalment_count
          from app_tuition_overdue(${uuidArray(enrolmentIds)}, null::date)`,
  )) as unknown as { enrolment_id: string; overdue_vnd: string; overdue_since: string; days_overdue: number; instalment_count: number }[];
  for (const r of rows) {
    out.set(r.enrolment_id, {
      enrolmentId: r.enrolment_id,
      overdueVnd: Number(r.overdue_vnd),
      overdueSince: r.overdue_since,
      daysOverdue: r.days_overdue,
      instalmentCount: r.instalment_count,
    });
  }
  return out;
}

export type StudentOverdue = {
  overdueVnd: number;
  /** Due date (`YYYY-MM-DD`) of the oldest unpaid instalment. */
  overdueSince: string;
  overdueCount: number;
};

/**
 * app_student_overdue (0056): the overdue rule summed over the student's active enrolments (issue
 * #120). Null when nothing is overdue or the caller reads no tuition for the student's branch.
 */
export async function getStudentOverdue(tx: Tx, studentId: string): Promise<StudentOverdue | null> {
  const rows = (await tx.execute(
    sql`select overdue_vnd, overdue_since::text as overdue_since, overdue_count from app_student_overdue(${studentId}::uuid)`,
  )) as unknown as { overdue_vnd: string; overdue_since: string; overdue_count: number }[];
  const r = rows[0];
  if (!r) return null;
  return { overdueVnd: Number(r.overdue_vnd), overdueSince: r.overdue_since, overdueCount: Number(r.overdue_count) };
}

/**
 * app_student_overdue for many students in one query (the enrolment import, #120): the same rule
 * (active enrolments of the student, app_tuition_overdue_rows as of today, read with the caller's
 * rights) summed per student. Students with nothing overdue are absent. Up to 1000 unique students per call (duplicates are ignored).
 */
export async function getStudentsOverdue(tx: Tx, ids: readonly string[]): Promise<Map<string, StudentOverdue>> {
  const out = new Map<string, StudentOverdue>();
  const studentIds = [...new Set(ids)];
  if (studentIds.length === 0) return out;
  if (studentIds.length > 1000) throw new RangeError("at most 1000 students per call");
  const rows = (await tx.execute(
    sql`select e.student_id::text as student_id, sum(o.overdue_vnd)::bigint as overdue_vnd,
               min(o.overdue_since)::text as overdue_since, count(*)::integer as overdue_count
          from app_tuition_overdue_rows(
                 array(select e2.id from enrolment e2
                        where e2.tenant_id = app_current_tenant_id()
                          and e2.student_id = any(${uuidArray(studentIds)}) and e2.status = 'active'),
                 null::date) o
          join enrolment e on e.tenant_id = app_current_tenant_id() and e.id = o.enrolment_id
         group by e.student_id`,
  )) as unknown as { student_id: string; overdue_vnd: string; overdue_since: string; overdue_count: number }[];
  for (const r of rows) {
    out.set(r.student_id, { overdueVnd: Number(r.overdue_vnd), overdueSince: r.overdue_since, overdueCount: Number(r.overdue_count) });
  }
  return out;
}

export type OverdueRow = {
  enrolmentId: string;
  studentId: string;
  /** Null only when the student is not visible to the caller. */
  studentCode: string | null;
  studentName: string | null;
  courseName: string | null;
  branchId: string;
  branchName: string | null;
  /** The credited salesperson of the enrolment. */
  salespersonName: string | null;
  overdueVnd: number;
  overdueSince: string;
  daysOverdue: number;
  instalmentCount: number;
  /** Latest contact outcome entered on a task of this enrolment, with when and by whom. */
  lastContact: { note: string; /** Calendar date `YYYY-MM-DD` in the tenant time zone. */ on: string; byName: string | null } | null;
};

export type OverduePage = { items: OverdueRow[]; nextCursor: string | null };

type OverdueDbRow = {
  enrolment_id: string;
  student_id: string;
  student_code: string | null;
  student_name: string | null;
  course_name: string | null;
  branch_id: string;
  branch_name: string | null;
  salesperson_name: string | null;
  overdue_vnd: string;
  overdue_since: string;
  days_overdue: number;
  instalment_count: number;
  contact_note: string | null;
  contact_on: string | null;
  contact_by_name: string | null;
};

/**
 * One page of the overdue list (AC3): active enrolments with something overdue, oldest unpaid
 * due date first (then enrolment id; keyset, ADR 0007), optionally one age bucket. Computed live
 * from the allocation rule, so it never lags behind a payment. Sales get only the enrolments
 * with a follow-up task assigned to them (the database's task policy decides which).
 */
export async function listOverdue(
  tx: Tx,
  filter: OverdueFilter,
  cursor: OverdueCursor | null = null,
  pageSize: number = OVERDUE_PAGE_SIZE,
): Promise<OverduePage> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > OVERDUE_MAX_PAGE) {
    throw new RangeError(`pageSize must be 1 to ${OVERDUE_MAX_PAGE}`);
  }
  if (filter.branchIds.length === 0) return { items: [], nextCursor: null };
  const range = filter.bucket ? OVERDUE_BUCKET_RANGE[filter.bucket] : null;
  const rows = (await tx.execute(sql`
    with ids as (
      select coalesce(array_agg(e.id), '{}'::uuid[]) as a
        from enrolment e
       where e.tenant_id = app_current_tenant_id() and e.status = 'active'
         and e.branch_id = any (${uuidArray(filter.branchIds)})
         and app_can_read_tuition(e.branch_id)
    ), od as (
      select o.* from ids cross join lateral app_tuition_overdue_rows(ids.a, null::date) o
    )
    select od.enrolment_id, e.student_id, s.student_code, s.full_name as student_name, co.name as course_name,
           e.branch_id, b.name as branch_name, u.full_name as salesperson_name,
           od.overdue_vnd, od.overdue_since::text as overdue_since, od.days_overdue, od.instalment_count,
           lc.outcome as contact_note,
           (lc.outcome_at at time zone (select tz.time_zone from tenant tz where tz.id = e.tenant_id))::date::text as contact_on, cb.full_name as contact_by_name
      from od
      join enrolment e on e.tenant_id = app_current_tenant_id() and e.id = od.enrolment_id
      left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
      left join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
      left join branch b on b.tenant_id = e.tenant_id and b.id = e.branch_id
      left join app_user u on u.tenant_id = e.tenant_id and u.id = e.salesperson_user_id
      left join lateral (
        select t.outcome, t.outcome_at, t.outcome_by
          from follow_up_task t
         where t.tenant_id = e.tenant_id and t.enrolment_id = e.id and t.kind = 'overdue' and t.outcome is not null
         order by t.outcome_at desc, t.id
         limit 1
      ) lc on true
      left join app_user cb on cb.tenant_id = e.tenant_id and cb.id = lc.outcome_by
     where (${range ? sql`od.days_overdue >= ${range.min}` : sql`true`})
       and (${range && range.max !== null ? sql`od.days_overdue <= ${range.max}` : sql`true`})
       and (${cursor ? sql`(od.overdue_since, od.enrolment_id) > (${cursor.overdueSince}::date, ${cursor.enrolmentId}::uuid)` : sql`true`})
       and (app_current_role() is distinct from 'sales'
            or exists (select 1 from follow_up_task t2
                        where t2.tenant_id = e.tenant_id and t2.enrolment_id = e.id
                          and t2.kind = 'overdue' and t2.status <> 'closed'))
     order by od.overdue_since, od.enrolment_id
     limit ${pageSize + 1}`)) as unknown as OverdueDbRow[];
  const more = rows.length > pageSize;
  const page = more ? rows.slice(0, pageSize) : rows;
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      enrolmentId: r.enrolment_id,
      studentId: r.student_id,
      studentCode: r.student_code,
      studentName: r.student_name,
      courseName: r.course_name,
      branchId: r.branch_id,
      branchName: r.branch_name,
      salespersonName: r.salesperson_name,
      overdueVnd: Number(r.overdue_vnd),
      overdueSince: r.overdue_since,
      daysOverdue: r.days_overdue,
      instalmentCount: r.instalment_count,
      lastContact: r.contact_note && r.contact_on ? { note: r.contact_note, on: r.contact_on, byName: r.contact_by_name } : null,
    })),
    nextCursor: more && last ? encodeOverdueCursor({ overdueSince: last.overdue_since, enrolmentId: last.enrolment_id }) : null,
  };
}

/**
 * Every overdue enrolment of the branches (the same rule and filter as listOverdue, no paging, no
 * names): the input of the finance report "overdue by age" (issue #168). Callers authorise the
 * finance report first; the database still limits rows to branches where the role reads tuition.
 */
export async function listOverdueFigures(tx: Tx, branchIds: readonly string[]): Promise<OverdueFigure[]> {
  if (branchIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    with ids as (
      select coalesce(array_agg(e.id), '{}'::uuid[]) as a
        from enrolment e
       where e.tenant_id = app_current_tenant_id() and e.status = 'active'
         and e.branch_id = any (${uuidArray(branchIds)})
         and app_can_read_tuition(e.branch_id)
    )
    select od.enrolment_id, e.student_id, e.branch_id, od.overdue_vnd, od.days_overdue
      from ids
     cross join lateral app_tuition_overdue_rows(ids.a, null::date) od
      join enrolment e on e.tenant_id = app_current_tenant_id() and e.id = od.enrolment_id
     order by od.enrolment_id`)) as unknown as { enrolment_id: string; student_id: string; branch_id: string; overdue_vnd: string; days_overdue: number }[];
  return rows.map((r) => ({
    enrolmentId: r.enrolment_id,
    studentId: r.student_id,
    branchId: r.branch_id,
    overdueVnd: Number(r.overdue_vnd),
    daysOverdue: r.days_overdue,
  }));
}

export type FollowUpTaskRow = {
  id: string;
  version: number;
  kind: FollowUpTaskKind;
  status: FollowUpTaskStatus;
  branchId: string;
  branchName: string | null;
  enrolmentId: string;
  studentId: string;
  studentCode: string | null;
  studentName: string | null;
  courseName: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  /** Due date, `YYYY-MM-DD` in the tenant calendar. */
  dueOn: string;
  outcome: string | null;
  /** When the outcome was entered: calendar date `YYYY-MM-DD` in the tenant time zone. */
  outcomeOn: string | null;
  /** Overdue now (the money rule, not the task's status): marking a task done never clears it (AC4). */
  overdueVnd: number | null;
  daysOverdue: number | null;
};

export type FollowUpTaskPage = { items: FollowUpTaskRow[]; nextCursor: string | null };

type TaskDbRow = {
  id: string;
  version: number;
  kind: FollowUpTaskKind;
  status: FollowUpTaskStatus;
  branch_id: string;
  branch_name: string | null;
  enrolment_id: string;
  student_id: string;
  student_code: string | null;
  student_name: string | null;
  course_name: string | null;
  assigned_user_id: string | null;
  assigned_name: string | null;
  due_on: string;
  outcome: string | null;
  outcome_on: string | null;
  overdue_vnd: string | null;
  days_overdue: number | null;
};

/**
 * One page of follow-up tasks, soonest due first (keyset on due date and id). `mine` = assigned
 * to the caller; `branch` = every task of the branches (owner, branch manager, accountant; the
 * database shows sales only their own whatever is asked).
 */
export async function listFollowUpTasks(
  tx: Tx,
  filter: TaskFilter,
  cursor: TaskCursor | null = null,
  pageSize: number = OVERDUE_PAGE_SIZE,
): Promise<FollowUpTaskPage> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > OVERDUE_MAX_PAGE) {
    throw new RangeError(`pageSize must be 1 to ${OVERDUE_MAX_PAGE}`);
  }
  if (filter.branchIds.length === 0) return { items: [], nextCursor: null };
  const rows = (await tx.execute(sql`
    select t.id, t.version, t.kind, t.status, t.branch_id, b.name as branch_name, t.enrolment_id, t.student_id,
           s.student_code, s.full_name as student_name, co.name as course_name,
           t.assigned_user_id, au.full_name as assigned_name, t.due_on::text as due_on, t.outcome,
           (t.outcome_at at time zone (select tz.time_zone from tenant tz where tz.id = t.tenant_id))::date::text as outcome_on,
           od.overdue_vnd, od.days_overdue
      from follow_up_task t
      join enrolment e on e.tenant_id = t.tenant_id and e.id = t.enrolment_id
      left join student s on s.tenant_id = t.tenant_id and s.id = t.student_id
      left join course co on co.tenant_id = t.tenant_id and co.id = e.course_id
      left join branch b on b.tenant_id = t.tenant_id and b.id = t.branch_id
      left join app_user au on au.tenant_id = t.tenant_id and au.id = t.assigned_user_id
      left join lateral app_tuition_overdue_rows(array[t.enrolment_id], null::date) od on true
     where t.tenant_id = app_current_tenant_id()
       and t.branch_id = any (${uuidArray(filter.branchIds)})
       and t.status = ${filter.status}
       and (${filter.scope === "mine" ? sql`t.assigned_user_id = app_current_user_id()` : sql`true`})
       and (${cursor ? sql`(t.due_on, t.id) > (${cursor.dueOn}::date, ${cursor.taskId}::uuid)` : sql`true`})
     order by t.due_on, t.id
     limit ${pageSize + 1}`)) as unknown as TaskDbRow[];
  const more = rows.length > pageSize;
  const page = more ? rows.slice(0, pageSize) : rows;
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      id: r.id,
      version: r.version,
      kind: r.kind,
      status: r.status,
      branchId: r.branch_id,
      branchName: r.branch_name,
      enrolmentId: r.enrolment_id,
      studentId: r.student_id,
      studentCode: r.student_code,
      studentName: r.student_name,
      courseName: r.course_name,
      assignedUserId: r.assigned_user_id,
      assignedUserName: r.assigned_name,
      dueOn: r.due_on,
      outcome: r.outcome,
      outcomeOn: r.outcome_on,
      overdueVnd: num(r.overdue_vnd),
      daysOverdue: r.days_overdue,
    })),
    nextCursor: more && last ? encodeTaskCursor({ dueOn: last.due_on, taskId: last.id }) : null,
  };
}

export type AssignableUser = { branchId: string; userId: string; name: string };

/**
 * Who a task of each branch may be assigned to: active users for whom app_follow_up_assignable()
 * is true at that branch (a tuition role working there; no HR, teacher, disabled or invited user).
 */
export async function listAssignableUsers(tx: Tx, branchIds: readonly string[]): Promise<AssignableUser[]> {
  if (branchIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    select b.id as branch_id, u.id as user_id, u.full_name as name
      from branch b
      join app_user u on u.tenant_id = b.tenant_id and u.status = 'active'
     where b.tenant_id = app_current_tenant_id() and b.id = any (${uuidArray(branchIds)})
       and app_follow_up_assignable(u.id, b.id)
     order by b.id, u.full_name, u.id`)) as unknown as { branch_id: string; user_id: string; name: string }[];
  return rows.map((r) => ({ branchId: r.branch_id, userId: r.user_id, name: r.name }));
}
