import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { branch, course, type LeavingReason, type StudentReportKind, type Tx } from "@/db";
import { auditPageView, writeAudit, type AuditRequest, type PageViewRequest } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, authorize, type PermissionContext } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import { studentReportFileName, studentReportSheets, type StudentReportExportLabels } from "./export";
import { levelKeyOf } from "./level-key";
import { buildStudentReport, type CourseCount, type EnrolmentGroup, type HeadcountPoint, type LeaverGroup, type StudentReport } from "./model";
import { addMonths, monthBounds, monthsBetween, type LeavingReasonKey } from "./params";


export type { StudentReport, StudentReportFigures, StudentReportRow } from "./model";

// Reports > Students (issue #169): new enrolments, renewals, returning students and leavers with
// reasons per month and branch. Reads `enrolment`, `renewal`, `transfer_amount` (only whether an
// `in` row exists, never an amount), `payment` (only when an enrolment's first desk payment was
// recorded, never an amount, #290), `student`, `student_leaving`, `course`, `app_user` directly as the
// caller, under row security. authorize(read, student_reports) comes first: enrolment is
// readable by HR and teachers at the database, so this check is the only guard for them.
// Nothing here is money. Definitions: docs/specs/architecture.md section 4 (#169).

export const STUDENT_REPORT_LIST_PAGE_MAX = 200;
export const STUDENT_REPORT_EXPORT_MAX = 5000;

export type StudentReportQuery = { branchIds: string[]; from: string; to: string };
export type StudentReportListQuery = StudentReportQuery & {
  kind: StudentReportKind;
  month?: string;
  leavingReason?: LeavingReasonKey;
  /** Active students only (#158, defaults row 398): those with no `consent_record` (any scope, granted or withdrawn) before the month end. */
  consent?: "missing";
  /** Only the students of these courses (#505, kinds active, new and left): the figure of one course, or of the courses of one level. Same rules as getStudentGroupMonth. */
  courseIds?: string[];
  /** For the audit entry only (#505): how the list was narrowed; the course id for a course, never the level text. */
  narrow?: { by: "course" | "level"; courseId?: string };
};
export type StudentReportEnrolmentItem = {
  kind: "new" | "renewal" | "returning";
  month: string;
  branchId: string;
  branchName: string;
  studentId: string;
  /** null: the student is not visible to the caller (now at a branch they do not hold). */
  studentCode: string | null;
  studentName: string | null;
  enrolmentId: string;
  courseName: string;
  startDate: string;
  salespersonName: string | null;
};
export type StudentReportActiveItem = {
  kind: "active";
  month: string;
  branchId: string;
  branchName: string;
  studentId: string;
  /** null: the student is not visible to the caller (now at a branch they do not hold). */
  studentCode: string | null;
  studentName: string | null;
  /** The courses the student was enrolled in at the branch during the month. */
  courseNames: string[];
};
export type StudentReportLeaverItem = {
  kind: "left";
  month: string;
  branchId: string;
  branchName: string;
  studentId: string;
  /** null: the student is not visible to the caller (now at a branch they do not hold). */
  studentCode: string | null;
  studentName: string | null;
  leftOn: string;
  leavingReason: LeavingReason | null;
  returnedOn: string | null;
  /** Days from the first course start at the branch (since they last came back) to the day they left; null with no course at the branch (#157, defaults row 381). */
  stayDays: number | null;
};
export type StudentReportItem = StudentReportEnrolmentItem | StudentReportLeaverItem | StudentReportActiveItem;

/** The branches a request covers: the branch named (already authorised) or the switcher's scope, limited to the report's branches. */
export function studentReportBranchIds(ctx: PermissionContext, branchParam: string | null, scopeBranchIds: readonly string[]): string[] {
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "student_reports"));
  return (branchParam ? [branchParam] : [...scopeBranchIds]).filter((id) => allowed.has(id));
}

function authorizeReport(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty report.
  authorize(ctx, "read", "student_reports");
  for (const id of branchIds) authorize(ctx, "read", "student_reports", id);
}

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

async function loadBranches(tx: Tx, ids: string[]) {
  const rows = ids.length ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, ids)) : [];
  return rows.sort((a, b) => a.name.localeCompare(b.name, "vi") || (a.id < b.id ? -1 : 1));
}

/**
 * The enrolments counted, with their kind, in `[startDate, endExclusiveDate)` at the branches `ids`.
 * "Returning" uses the commission's order of a student's enrolments (defaults row 140,
 * app_commission_enrolment_kind since migration 0083, #290): start date, then when it was saved,
 * then when its first desk payment was recorded (imported payments left out, since an import undo
 * deletes them; none yet: last), then id. Read as the signed-in user under row security: a sibling
 * enrolment at a branch the reader cannot see is not seen at all (as before #290), and the payments
 * of a visible enrolment are always visible, because a payment carries its enrolment's branch and
 * every role that reads this report reads the payments of its branches.
 */
function enrolmentKinds(tenantId: string, ids: SQL, startDate: string, endExclusiveDate: string): SQL {
  return sql`select e.id, e.tenant_id, e.branch_id, e.student_id, e.course_id, e.start_date, e.salesperson_user_id,
                    to_char(e.start_date, 'YYYY-MM') as month,
                    case
                      when exists (select 1 from renewal r where r.tenant_id = e.tenant_id and r.renewed_enrolment_id = e.id and r.status = 'renewed') then 'renewal'
                      when exists (select 1 from enrolment o
                                     cross join lateral (select coalesce(min(p.created_at), 'infinity'::timestamptz) as at from payment p
                                                          where p.tenant_id = o.tenant_id and p.enrolment_id = o.id and p.import_job_id is null) op
                                    where o.tenant_id = e.tenant_id and o.student_id = e.student_id and o.id <> e.id and o.status <> 'cancelled'
                                      and (o.start_date, o.created_at, op.at, o.id) < (e.start_date, e.created_at, ep.at, e.id)) then 'returning'
                      else 'new'
                    end as kind
               from enrolment e
              cross join lateral (select coalesce(min(p.created_at), 'infinity'::timestamptz) as at from payment p
                                   where p.tenant_id = e.tenant_id and p.enrolment_id = e.id and p.import_job_id is null) ep
              where e.tenant_id = ${tenantId}::uuid and e.branch_id = any(${ids}) and e.status <> 'cancelled'
                and e.start_date >= ${startDate}::date and e.start_date < ${endExclusiveDate}::date
                and not exists (select 1 from transfer_amount ta where ta.tenant_id = e.tenant_id and ta.enrolment_id = e.id and ta.direction = 'in')`;
}

/** One row per student, branch and month: the last leaving of that month. */
function leaversOfRange(tenantId: string, ids: SQL, zone: string, startDate: string, endExclusiveDate: string): SQL {
  return sql`select distinct on (m.branch_id, m.month, m.student_id) m.id, m.seq, m.tenant_id, m.branch_id, m.student_id, m.leaving_reason, m.left_at, m.returned_at, m.month
               from (select l.id, l.seq, l.tenant_id, l.branch_id, l.student_id, l.leaving_reason, l.left_at, l.returned_at,
                            to_char(l.left_at at time zone ${zone}::text, 'YYYY-MM') as month
                       from student_leaving l
                      where l.tenant_id = ${tenantId}::uuid and l.branch_id = any(${ids})
                        and l.left_at >= ((${startDate}::date)::timestamp at time zone ${zone}::text)
                        and l.left_at < ((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)) m
              order by m.branch_id, m.month, m.student_id, m.left_at desc, m.seq desc`;
}

/**
 * The leavers of leaversOfRange with `stay_days` (defaults row 381): from the first non-cancelled enrolment at the branch that
 * started after the student's previous leaving there (or ever) and on or before the day they left, to that day. null when none.
 */
function leaversWithStay(tenantId: string, ids: SQL, zone: string, startDate: string, endExclusiveDate: string): SQL {
  return sql`select x.*, (x.left_at at time zone ${zone}::text)::date - st.first_start as stay_days
               from (${leaversOfRange(tenantId, ids, zone, startDate, endExclusiveDate)}) x
               left join lateral (
                 select min(e.start_date) as first_start
                   from enrolment e
                  where e.tenant_id = x.tenant_id and e.student_id = x.student_id and e.branch_id = x.branch_id and e.status <> 'cancelled'
                    and e.start_date <= (x.left_at at time zone ${zone}::text)::date
                    and e.start_date > coalesce((select (p.left_at at time zone ${zone}::text)::date from student_leaving p
                                                  where p.tenant_id = x.tenant_id and p.student_id = x.student_id and p.branch_id = x.branch_id and p.left_at < x.left_at
                                                  order by p.left_at desc limit 1), '-infinity'::date)) st on true`;
}

/**
 * The course(s) a leaver was last taking (defaults row 460, #505), as a subquery of correlated rows `course_id` for the leaving
 * row `x` (a row of leaversOfRange): the student's non-cancelled enrolments at that branch that started on or before the leaving
 * day and after any earlier leaving there (the window of row 381). Last day = the earlier of the leaving day and the end date;
 * with no end date the leaving day while the enrolment is `active`, else its start date. The enrolment(s) with the latest last day
 * win; a tie counts in each course. No row: the student has no such enrolment.
 */
function leaverCourses(zone: string): SQL {
  return sql`select c.course_id
               from (select e.course_id,
                            case when e.end_date is not null then least(e.end_date, (x.left_at at time zone ${zone}::text)::date)
                                 when e.status = 'active' then (x.left_at at time zone ${zone}::text)::date
                                 else e.start_date end as last_day,
                            max(case when e.end_date is not null then least(e.end_date, (x.left_at at time zone ${zone}::text)::date)
                                     when e.status = 'active' then (x.left_at at time zone ${zone}::text)::date
                                     else e.start_date end) over () as best_day
                       from enrolment e
                      where e.tenant_id = x.tenant_id and e.student_id = x.student_id and e.branch_id = x.branch_id and e.status <> 'cancelled'
                        and e.start_date <= (x.left_at at time zone ${zone}::text)::date
                        and e.start_date > coalesce((select (p.left_at at time zone ${zone}::text)::date from student_leaving p
                                                      where p.tenant_id = x.tenant_id and p.student_id = x.student_id and p.branch_id = x.branch_id and p.left_at < x.left_at
                                                      order by p.left_at desc limit 1), '-infinity'::date)) c
              where c.last_day = c.best_day`;
}

/**
 * Active students (defaults row 379): one row per month of `months` (columns month, first_day, next_first), enrolment and
 * student: a non-cancelled enrolment at the branch that started before the next month and had not ended before the month began
 * (no end date: while it is `active`), unless the student left the branch before the month began and was still away at its end.
 * Paused students count.
 */
function activeEnrolments(tenantId: string, ids: SQL, zone: string, months: SQL): SQL {
  return sql`select m.month, m.next_first, e.branch_id, e.student_id, e.id as enrolment_id, e.course_id
               from (${months}) m
               join enrolment e on e.tenant_id = ${tenantId}::uuid and e.branch_id = any(${ids}) and e.status <> 'cancelled'
                               and e.start_date < m.next_first and (e.end_date >= m.first_day or (e.end_date is null and e.status = 'active'))
              where not exists (select 1 from student_leaving l
                                 where l.tenant_id = e.tenant_id and l.branch_id = e.branch_id and l.student_id = e.student_id
                                   and l.left_at < (m.first_day::timestamp at time zone ${zone}::text)
                                   and (l.returned_at is null or l.returned_at >= (m.next_first::timestamp at time zone ${zone}::text)))`;
}

export type StudentActivityMonths = {
  cells: { month: string; branchId: string; active: number; stayLeavers: number; staySumDays: number }[];
  /** Distinct students across the branches asked for (a student at two branches once). */
  combined: { month: string; active: number }[];
};

/**
 * Per month and branch, for the owner's students and growth overview (issue #157, defaults rows 379 and 381): the active students
 * and the length of stay of that month's leavers (`stayLeavers` leavers with a known stay, `staySumDays` their days), plus the
 * distinct active students across all the branches. Two grouped queries for the whole range. Nothing here is money.
 */
export async function getStudentActivityMonths(tx: Tx, ctx: StaffContext, q: StudentReportQuery): Promise<StudentActivityMonths> {
  authorizeReport(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branches = await loadBranches(tx, q.branchIds);
  if (branches.length === 0) return { cells: [], combined: [] };
  const ids = uuidArray(branches.map((b) => b.id));
  const months = sql`select to_char(d, 'YYYY-MM') as month, d::date as first_day, (d + interval '1 month')::date as next_first
                       from generate_series(${`${q.from}-01`}::timestamp, ${`${q.to}-01`}::timestamp, interval '1 month') d`;
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const [active, stay] = await Promise.all([
    run<{ month: string; branch_id: string | null; n: number }>(
      tx,
      sql`select a.month, a.branch_id, count(distinct a.student_id)::int as n
            from (${activeEnrolments(ctx.tenantId, ids, zone, months)}) a
           group by grouping sets ((a.month, a.branch_id), (a.month))`,
    ),
    run<{ month: string; branch_id: string; leavers: number; days: number }>(
      tx,
      sql`select y.branch_id, y.month, count(*)::int as leavers, coalesce(sum(y.stay_days), 0)::int as days
            from (${leaversWithStay(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) y
           where y.stay_days is not null
           group by 1, 2`,
    ),
  ]);
  const cells = new Map<string, StudentActivityMonths["cells"][number]>();
  const cell = (month: string, branchId: string) => {
    const key = `${month}|${branchId}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { month, branchId, active: 0, stayLeavers: 0, staySumDays: 0 }));
    return c;
  };
  const combined: StudentActivityMonths["combined"] = [];
  for (const r of active) {
    if (r.branch_id === null) combined.push({ month: r.month, active: r.n });
    else cell(r.month, r.branch_id).active = r.n;
  }
  for (const r of stay) {
    const c = cell(r.month, r.branch_id);
    c.stayLeavers = r.leavers;
    c.staySumDays = r.days;
  }
  return { cells: [...cells.values()].sort((a, b) => a.month.localeCompare(b.month) || a.branchId.localeCompare(b.branchId)), combined: combined.sort((a, b) => a.month.localeCompare(b.month)) };
}

/**
 * The courses a list is narrowed to (#505): one course (`courseId`) or every course of a level (`level`, the key of levelKeyOf).
 * Courses are tenant-wide and readable by all staff; the list's own branch filter keeps other branches' students out. Never throws
 * for an unknown course: the list is then empty.
 */
export async function resolveCourseFilter(tx: Tx, q: { courseId?: string | null; level?: string | null }): Promise<{ ids: string[]; label: string } | undefined> {
  if (!q.courseId && !q.level) return undefined;
  const rows = await tx.select({ id: course.id, name: course.name, level: course.level }).from(course);
  rows.sort((x, y) => x.name.localeCompare(y.name, "vi") || (x.id < y.id ? -1 : 1));
  if (q.courseId) {
    const c = rows.find((r) => r.id === q.courseId);
    return { ids: [q.courseId], label: c?.name ?? "" };
  }
  const inLevel = rows.filter((c) => levelKeyOf(c.level) === q.level);
  return { ids: inLevel.map((c) => c.id), label: inLevel[0]?.level?.trim() ?? "" };
}

export type StudentGroupMonth = {
  cells: { groupKey: string; active: number; newCount: number; leftCount: number }[];
  /** Leavers of the month in no row because no course could be found for them (defaults row 460). */
  leftWithoutCourse: number;
};

/**
 * Students studying, new students and students who left in ONE month, per group of courses (a course, or a level: the caller
 * says which group each course is in), for the owner's course and level comparison (issue #505, defaults rows 460 to 462). The
 * same fragments as the branch figures (`activeEnrolments`, `enrolmentKinds`, `leaversOfRange`), so a list opened from a figure
 * (`courseIds` of listStudentReportItems) agrees with its count. `groups` is passed as two arrays and joined on the course, so a
 * student in two courses of one level counts once in that level; the groups' counts are not meant to be added together.
 * `active`: distinct students over the chosen branches; `newCount`: new enrolments (row 181); `leftCount`: distinct leavings.
 * Three grouped queries whatever the number of courses. Nothing here is money.
 */
export async function getStudentGroupMonth(tx: Tx, ctx: StaffContext, q: { branchIds: string[]; month: string; groups: { courseId: string; groupKey: string }[] }): Promise<StudentGroupMonth> {
  authorizeReport(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branches = await loadBranches(tx, q.branchIds);
  if (branches.length === 0 || q.groups.length === 0) return { cells: [], leftWithoutCourse: 0 };
  const ids = uuidArray(branches.map((b) => b.id));
  const courseArr = uuidArray(q.groups.map((g) => g.courseId));
  const keyArr = sql`array[${sql.join(
    q.groups.map((g) => sql`${g.groupKey}`),
    sql`, `,
  )}]::text[]`;
  const groups = sql`select * from unnest(${courseArr}, ${keyArr}) as g(course_id, group_key)`;
  const months = sql`select ${q.month}::text as month, ${`${q.month}-01`}::date as first_day, (${`${q.month}-01`}::date + interval '1 month')::date as next_first`;
  const { startDate, endExclusiveDate } = monthBounds(q.month, q.month);
  const [active, added, left] = await Promise.all([
    run<{ group_key: string; n: number }>(
      tx,
      sql`select g.group_key, count(distinct a.student_id)::int as n
            from (${activeEnrolments(ctx.tenantId, ids, zone, months)}) a
            join (${groups}) g on g.course_id = a.course_id
           group by 1`,
    ),
    run<{ group_key: string; n: number }>(
      tx,
      sql`select g.group_key, count(*)::int as n
            from (${enrolmentKinds(ctx.tenantId, ids, startDate, endExclusiveDate)}) k
            join (${groups}) g on g.course_id = k.course_id
           where k.kind = 'new'
           group by 1`,
    ),
    run<{ group_key: string | null; n: number }>(
      tx,
      sql`select g.group_key, count(distinct x.id)::int as n
            from (${leaversOfRange(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) x
            cross join lateral (${leaverCourses(zone)}) lc
            join (${groups}) g on g.course_id = lc.course_id
           group by 1
          union all
          select null, count(*)::int
            from (${leaversOfRange(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) x
           where not exists (select 1 from (${leaverCourses(zone)}) lc)`,
    ),
  ]);
  const cells = new Map<string, StudentGroupMonth["cells"][number]>();
  const cell = (groupKey: string) => {
    let c = cells.get(groupKey);
    if (!c) cells.set(groupKey, (c = { groupKey, active: 0, newCount: 0, leftCount: 0 }));
    return c;
  };
  for (const r of active) cell(r.group_key).active = r.n;
  for (const r of added) cell(r.group_key).newCount = r.n;
  let leftWithoutCourse = 0;
  for (const r of left) {
    if (r.group_key === null) leftWithoutCourse = r.n;
    else cell(r.group_key).leftCount = r.n;
  }
  return { cells: [...cells.values()].sort((a, b) => a.groupKey.localeCompare(b.groupKey)), leftWithoutCourse };
}

/** `exists`-able subquery: the student has at least one consent record (any scope, granted or withdrawn) that occurred before `before` (a timestamptz expression). */
function consentRecordedBefore(tenantId: string, studentId: SQL, before: SQL): SQL {
  return sql`select 1 from consent_record cr where cr.tenant_id = ${tenantId}::uuid and cr.student_id = ${studentId} and cr.occurred_at < ${before}`;
}

export type ConsentCoverageMonths = {
  cells: { month: string; branchId: string; active: number; consentRecorded: number }[];
  /** Distinct students across the branches asked for (a student at two branches once). */
  combined: { month: string; active: number; consentRecorded: number }[];
};

/**
 * Per month and branch, for the owner's teaching and parents overview (issue #158, defaults row 398): the month's active students
 * (the same `activeEnrolments` fragment as getStudentActivityMonths, so `active` equals its figure) and how many of them have at least one
 * consent record (any scope, granted or withdrawn) before the end of the month (the current month: now, as no record is dated later).
 * One grouped query for the range, plus distinct students across the branches. Nothing here is money.
 */
export async function getConsentCoverageMonths(tx: Tx, ctx: StaffContext, q: StudentReportQuery): Promise<ConsentCoverageMonths> {
  authorizeReport(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branches = await loadBranches(tx, q.branchIds);
  if (branches.length === 0) return { cells: [], combined: [] };
  const ids = uuidArray(branches.map((b) => b.id));
  const months = sql`select to_char(d, 'YYYY-MM') as month, d::date as first_day, (d + interval '1 month')::date as next_first
                       from generate_series(${`${q.from}-01`}::timestamp, ${`${q.to}-01`}::timestamp, interval '1 month') d`;
  const rows = await run<{ month: string; branch_id: string | null; active: number; recorded: number }>(
    tx,
    sql`select x.month, x.branch_id, count(distinct x.student_id)::int as active,
               (count(distinct x.student_id) filter (where x.recorded))::int as recorded
          from (select a.month, a.branch_id, a.student_id,
                       exists (${consentRecordedBefore(ctx.tenantId, sql`a.student_id`, sql`(a.next_first::timestamp at time zone ${zone}::text)`)}) as recorded
                  from (${activeEnrolments(ctx.tenantId, ids, zone, months)}) a) x
         group by grouping sets ((x.month, x.branch_id), (x.month))`,
  );
  const cells: ConsentCoverageMonths["cells"] = [];
  const combined: ConsentCoverageMonths["combined"] = [];
  for (const r of rows) {
    if (r.branch_id === null) combined.push({ month: r.month, active: r.active, consentRecorded: r.recorded });
    else cells.push({ month: r.month, branchId: r.branch_id, active: r.active, consentRecorded: r.recorded });
  }
  return { cells: cells.sort((a, b) => a.month.localeCompare(b.month) || a.branchId.localeCompare(b.branchId)), combined: combined.sort((a, b) => a.month.localeCompare(b.month)) };
}

export type ZaloLinkCoverage = {
  /** The running month in the center's time zone: whose active students are counted. */
  month: string;
  cells: { branchId: string; active: number; zaloLinked: number }[];
  /** Distinct students across the branches asked for (a student at two branches once). */
  combined: { active: number; zaloLinked: number };
};

/**
 * "Families linked to Zalo" (issue #514, defaults row 486), always as of now: this month's active students (the same
 * `activeEnrolments` as consent coverage, so `active` equals its figure for the running month) and how many of them have at least
 * one parent linked to the center's Zalo account who has not unfollowed it. No earlier month: a link that ends is deleted, so the
 * past cannot be worked out. Each branch asked for has a cell. Counts only; a Zalo id never leaves the database
 * (`app_zalo_linked_students`, 0188). The caller checks FEATURE_ZALO_LINKING and does not call this while it is off.
 */
export async function getZaloLinkCoverage(tx: Tx, ctx: StaffContext, q: { branchIds: string[] }, now: Date = new Date()): Promise<ZaloLinkCoverage> {
  authorizeReport(ctx, q.branchIds);
  authorize(ctx, "read", "zalo_links");
  for (const id of q.branchIds) authorize(ctx, "read", "zalo_links", id);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const month = todayIn(zone, now).slice(0, 7);
  const branches = await loadBranches(tx, q.branchIds);
  if (branches.length === 0) return { month, cells: [], combined: { active: 0, zaloLinked: 0 } };
  const ids = uuidArray(branches.map((b) => b.id));
  const first = `${month}-01`;
  const months = sql`select ${month}::text as month, ${first}::date as first_day, (${first}::date + interval '1 month')::date as next_first`;
  const rows = await run<{ branch_id: string | null; active: number; linked: number }>(
    tx,
    sql`with linked as materialized (select z.student_id from app_zalo_linked_students() z)
        select a.branch_id, count(distinct a.student_id)::int as active,
               (count(distinct a.student_id) filter (where l.student_id is not null))::int as linked
          from (${activeEnrolments(ctx.tenantId, ids, zone, months)}) a
          left join linked l on l.student_id = a.student_id
         group by grouping sets ((a.branch_id), ())`,
  );
  const of = (branchId: string | null) => {
    const r = rows.find((x) => x.branch_id === branchId);
    return { active: r?.active ?? 0, zaloLinked: r?.linked ?? 0 };
  };
  return { month, cells: branches.map((b) => ({ branchId: b.id, ...of(b.id) })), combined: of(null) };
}

export async function getStudentReport(tx: Tx, ctx: StaffContext, q: StudentReportQuery): Promise<StudentReport> {
  authorizeReport(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branches = await loadBranches(tx, q.branchIds);
  if (branches.length === 0) return buildStudentReport({ ...q, branches, enrolments: [], leavers: [] });
  const ids = uuidArray(branches.map((b) => b.id));
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const [enrolments, leavers] = await Promise.all([
    run<{ branch_id: string; month: string; kind: EnrolmentGroup["kind"]; n: number }>(
      tx,
      sql`select k.branch_id, k.month, k.kind, count(*)::int as n from (${enrolmentKinds(ctx.tenantId, ids, startDate, endExclusiveDate)}) k group by 1, 2, 3`,
    ),
    run<{ branch_id: string; month: string; reason: LeavingReasonKey; n: number }>(
      tx,
      sql`select x.branch_id, x.month, coalesce(x.leaving_reason, 'none') as reason, count(*)::int as n from (${leaversOfRange(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) x group by 1, 2, 3`,
    ),
  ]);
  return buildStudentReport({
    ...q,
    branches,
    enrolments: enrolments.map((r) => ({ branchId: r.branch_id, month: r.month, kind: r.kind, count: r.n })),
    leavers: leavers.map((r): LeaverGroup => ({ branchId: r.branch_id, month: r.month, reason: r.reason, count: r.n })),
  });
}

export type StudentDashboardExtras = {
  /** One point per month from the month before `from` to `to`, oldest first (the first is only the previous period's closing balance). */
  headcount: HeadcountPoint[];
  /** New enrolments of the range per course (branches summed), the same rows as the "new" figure. */
  newByCourse: CourseCount[];
};

/**
 * What the dashboard adds to the figures (issue #384), two grouped queries for the whole range, never one per month or course.
 * Headcount is a balance read at a month end (today for the current month): the students with an enrolment at the branch
 * that is not cancelled, started on or before that day and not ended (an enrolment with no end date counts while it is
 * `active`), leaving out students who had left and not come back by then; paused students still count, as in defaults row
 * 261, and `paused` is the students whose every such enrolment was paused that day. Pauses are read from the `pause` table
 * under row security, which only the owner, branch managers and accountants pass: `withPauses` is false for the others and
 * `paused` is then 0 and not shown. Nothing here is money.
 */
export async function getStudentDashboardExtras(tx: Tx, ctx: StaffContext, q: StudentReportQuery & { withPauses: boolean }): Promise<StudentDashboardExtras> {
  authorizeReport(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branches = await loadBranches(tx, q.branchIds);
  const first = addMonths(q.from, -1);
  if (branches.length === 0) return { headcount: monthsBetween(first, q.to).map((month) => ({ month, studying: 0, paused: 0 })), newByCourse: [] };
  const ids = uuidArray(branches.map((b) => b.id));
  const today = todayIn(zone);
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const pausedOn = q.withPauses
    ? sql`exists (select 1 from pause p where p.tenant_id = e.tenant_id and p.enrolment_id = e.id and p.status = 'active' and m.asof between p.starts_on and p.ends_on)`
    : sql`false`;
  const [heads, courses] = await Promise.all([
    run<{ month: string; studying: number; paused: number }>(
      tx,
      sql`with m as (select to_char(d, 'YYYY-MM') as month, least((d + interval '1 month' - interval '1 day')::date, ${today}::date) as asof
                       from generate_series(${`${first}-01`}::date, ${`${q.to}-01`}::date, interval '1 month') d),
               s as (select m.month, e.branch_id, e.student_id, bool_and(${pausedOn}) as paused
                       from m
                       join enrolment e on e.tenant_id = ${ctx.tenantId}::uuid and e.branch_id = any(${ids}) and e.status <> 'cancelled'
                                       and e.start_date <= m.asof and (e.end_date >= m.asof or (e.end_date is null and e.status = 'active'))
                      where not exists (select 1 from student_leaving l
                                         where l.tenant_id = e.tenant_id and l.branch_id = e.branch_id and l.student_id = e.student_id
                                           and l.left_at < ((m.asof + 1)::timestamp at time zone ${zone}::text)
                                           and (l.returned_at is null or l.returned_at >= ((m.asof + 1)::timestamp at time zone ${zone}::text)))
                      group by m.month, e.branch_id, e.student_id)
          select m.month, count(s.student_id)::int as studying, (count(s.student_id) filter (where s.paused))::int as paused
            from m left join s on s.month = m.month
           group by m.month order by m.month`,
    ),
    run<{ course_id: string; name: string; n: number }>(
      tx,
      sql`select c.id as course_id, c.name, count(*)::int as n
            from (${enrolmentKinds(ctx.tenantId, ids, startDate, endExclusiveDate)}) k
            join course c on c.tenant_id = k.tenant_id and c.id = k.course_id
           where k.kind = 'new'
           group by c.id, c.name`,
    ),
  ]);
  return {
    headcount: heads.map((r) => ({ month: r.month, studying: r.studying, paused: r.paused })),
    newByCourse: courses.map((r) => ({ courseId: r.course_id, name: r.name, count: r.n })),
  };
}

/** The students behind a figure, at most `max` (the page: 200); `truncated` says there were more. */
export async function listStudentReportItems(tx: Tx, ctx: StaffContext, q: StudentReportListQuery, max: number = STUDENT_REPORT_LIST_PAGE_MAX): Promise<{ items: StudentReportItem[]; truncated: boolean }> {
  authorizeReport(ctx, q.branchIds);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branches = await loadBranches(tx, q.branchIds);
  if (branches.length === 0) return { items: [], truncated: false };
  const name = new Map(branches.map((b) => [b.id, b.name]));
  const ids = uuidArray(branches.map((b) => b.id));
  const from = q.month && monthsBetween(q.from, q.to).includes(q.month) ? q.month : q.from;
  const to = q.month && monthsBetween(q.from, q.to).includes(q.month) ? q.month : q.to;
  const { startDate, endExclusiveDate } = monthBounds(from, to);
  const courseFilter = (col: SQL): SQL => (q.courseIds ? sql`and ${col} = any(${uuidArray(q.courseIds)})` : sql``);
  if (q.kind === "active") {
    // One month: the one named, else the last of the range.
    const month = q.month && monthsBetween(q.from, q.to).includes(q.month) ? q.month : q.to;
    const months = sql`select ${month}::text as month, ${`${month}-01`}::date as first_day, (${`${month}-01`}::date + interval '1 month')::date as next_first`;
    // `consent=missing` (#158): no consent row of any scope or decision before the month end (the opposite of getConsentCoverageMonths' consentRecorded).
    const consentFilter = q.consent === "missing" ? sql`and not exists (${consentRecordedBefore(ctx.tenantId, sql`a.student_id`, sql`(${`${month}-01`}::date + interval '1 month')::timestamp at time zone ${zone}::text`)})` : sql``;
    const rows = await run<{ branch_id: string; student_id: string; student_code: string | null; student_name: string | null; courses: string[] }>(
      tx,
      sql`select a.branch_id, a.student_id, s.student_code, s.full_name as student_name, array_agg(distinct c.name order by c.name) as courses
            from (${activeEnrolments(ctx.tenantId, ids, zone, months)}) a
            left join student s on s.tenant_id = ${ctx.tenantId}::uuid and s.id = a.student_id
            join course c on c.tenant_id = ${ctx.tenantId}::uuid and c.id = a.course_id
           where true ${consentFilter} ${courseFilter(sql`a.course_id`)}
           group by a.branch_id, a.student_id, s.student_code, s.full_name
           order by (select b.name from branch b where b.id = a.branch_id), s.full_name, a.student_id
           limit ${max + 1}`,
    );
    return {
      items: rows.slice(0, max).map((r): StudentReportActiveItem => ({ kind: "active", month, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name, courseNames: r.courses })),
      truncated: rows.length > max,
    };
  }
  if (q.kind === "left") {
    const reasonFilter = q.leavingReason === undefined ? sql`` : q.leavingReason === "none" ? sql`and x.leaving_reason is null` : sql`and x.leaving_reason = ${q.leavingReason}`;
    const rows = await run<{ branch_id: string; month: string; student_id: string; student_code: string | null; student_name: string | null; left_on: string; leaving_reason: LeavingReason | null; returned_on: string | null; stay_days: number | null }>(
      tx,
      sql`select x.branch_id, x.month, x.student_id, s.student_code, s.full_name as student_name,
                 to_char(x.left_at at time zone ${zone}::text, 'YYYY-MM-DD') as left_on, x.leaving_reason,
                 to_char(x.returned_at at time zone ${zone}::text, 'YYYY-MM-DD') as returned_on, x.stay_days::int as stay_days
            from (${leaversWithStay(ctx.tenantId, ids, zone, startDate, endExclusiveDate)}) x
            left join student s on s.tenant_id = x.tenant_id and s.id = x.student_id
           where true ${reasonFilter} ${q.courseIds ? sql`and exists (select 1 from (${leaverCourses(zone)}) lc where lc.course_id = any(${uuidArray(q.courseIds)}))` : sql``}
           order by x.left_at, x.seq limit ${max + 1}`,
    );
    return {
      items: rows.slice(0, max).map((r): StudentReportLeaverItem => ({ kind: "left", month: r.month, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name, leftOn: r.left_on, leavingReason: r.leaving_reason, returnedOn: r.returned_on, stayDays: r.stay_days })),
      truncated: rows.length > max,
    };
  }
  const rows = await run<{ id: string; branch_id: string; month: string; student_id: string; student_code: string | null; student_name: string | null; course_name: string; start_date: string; salesperson_name: string | null }>(
    tx,
    sql`select k.id, k.branch_id, k.month, k.student_id, s.student_code, s.full_name as student_name, c.name as course_name, k.start_date::text as start_date, u.full_name as salesperson_name
          from (${enrolmentKinds(ctx.tenantId, ids, startDate, endExclusiveDate)}) k
          left join student s on s.tenant_id = k.tenant_id and s.id = k.student_id
          join course c on c.tenant_id = k.tenant_id and c.id = k.course_id
          left join app_user u on u.tenant_id = k.tenant_id and u.id = k.salesperson_user_id
         where k.kind = ${q.kind} ${courseFilter(sql`k.course_id`)}
         order by k.start_date, (select b.name from branch b where b.id = k.branch_id), s.full_name, k.id
         limit ${max + 1}`,
  );
  const kind = q.kind;
  return {
    items: rows.slice(0, max).map((r): StudentReportEnrolmentItem => ({ kind, month: r.month, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name, enrolmentId: r.id, courseName: r.course_name, startDate: r.start_date, salespersonName: r.salesperson_name })),
    truncated: rows.length > max,
  };
}

/** `student_report.list_viewed` per load of a drill-down: one entry per branch in scope, with that branch's rows. Never names. */
export async function recordStudentReportListView(tx: Tx, ctx: StaffContext, q: StudentReportListQuery, items: { branchId: string }[], request?: PageViewRequest): Promise<void> {
  const branchIds = [...new Set(q.branchIds)];
  if (branchIds.length === 0) return;
  for (const branchId of branchIds) {
    await auditPageView(tx, request, {
      action: "student_report.list_viewed",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: { kind: q.kind, ...(q.month ? { month: q.month } : {}), ...(q.kind === "left" && q.leavingReason ? { leavingReason: q.leavingReason } : {}), ...(q.kind === "active" && q.consent ? { consent: q.consent } : {}), ...(q.narrow ? { narrowedBy: q.narrow.by, ...(q.narrow.courseId ? { courseId: q.narrow.courseId } : {}) } : {}), rows: items.filter((x) => x.branchId === branchId).length, branchCount: branchIds.length },
    });
  }
}

export type StudentReportFile = { bytes: Uint8Array; fileName: string };

/** Builds the Excel file and writes one `student_report.exported` per branch in the same transaction: no file without its entry. */
export async function buildStudentReportFile(tx: Tx, ctx: StaffContext, q: StudentReportQuery, labels: StudentReportExportLabels, request?: AuditRequest, now: Date = new Date()): Promise<StudentReportFile> {
  const report = await getStudentReport(tx, ctx, q);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const cap = STUDENT_REPORT_EXPORT_MAX;
  const [enrolRes, leaverRes] = await Promise.all([
    Promise.all((["new", "renewal", "returning"] as const).map((kind) => listStudentReportItems(tx, ctx, { ...q, kind }, cap))),
    listStudentReportItems(tx, ctx, { ...q, kind: "left" }, cap),
  ]);
  // The three kinds are listed apart (each capped); merged by start date for one sheet, then capped again.
  const merged = (enrolRes.flatMap((r) => r.items) as StudentReportEnrolmentItem[]).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.branchName.localeCompare(b.branchName, "vi") || (a.studentName ?? "").localeCompare(b.studentName ?? "", "vi"));
  const enrolments = merged.slice(0, cap);
  const leavers = leaverRes.items as StudentReportLeaverItem[];
  const enrolTruncated = merged.length > cap || enrolRes.some((r) => r.truncated);
  const truncated = enrolTruncated || leaverRes.truncated;
  const branchIds = [...new Set(q.branchIds)];
  for (const branchId of branchIds) {
    await writeAudit(tx, {
      action: "student_report.exported",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: {
        month: q.from,
        toMonth: q.to,
        rows: enrolments.filter((x) => x.branchId === branchId).length + leavers.filter((x) => x.branchId === branchId).length,
        truncated,
        branchCount: branchIds.length,
      },
      request,
    });
  }
  const today = todayIn(zone, now);
  return {
    bytes: writeXlsx(studentReportSheets({ ...report, from: q.from, to: q.to }, enrolments, leavers, labels)),
    fileName: studentReportFileName(q.from, q.to, today),
  };
}
