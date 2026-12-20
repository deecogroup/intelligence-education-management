import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { auditPageView, type PageViewRequest } from "@/lib/audit";
import { todayIn } from "@/lib/format/date";
import { authorize } from "@/lib/permissions/map";
import { monthBounds } from "@/features/finance-reports/cash-params";
import { tenantTimeZone } from "@/features/teachers/timetable";

// Student-care figures per month and branch for the owner's overview (issue #158, architecture.md "Planned: owner teaching and
// parent figures", defaults rows 390, 392, 393): attendance marks, lesson reports saved the same day, make-up credits outstanding and
// expired. Slice B owns attendance, lesson_report and makeup_credit. class_session and class_enrolment (slice C) are joined only for
// the session's start, status and the place's tag: a documented cross-slice join read under row security, as the students report
// reads B's renewals. Authorizes `attendance`, `lesson_reports` and `makeup_credits` (the role, then each branch) first. Three grouped
// queries for the whole range. Nothing here is money. `listMakeupCreditItems` names students: the page that shows it writes the audit entry.

export type Range = { branchIds: string[]; from: string; to: string };

export type CareCell = {
  month: string;
  branchId: string;
  /** Attendance marks of the month's sessions (not cancelled), places tagged regular or make-up. */
  marks: number;
  /** Of those, present or late. */
  attended: number;
  /** Sessions of the month whose local day has ended. */
  reportDays: number;
  /** Of those, the ones whose lesson report was first saved on the session's local day. */
  reportSameDay: number;
  /** Credits waiting (available or scheduled) at the month's end (the current month: now). */
  makeupOutstanding: number;
  /** Credits that expired in the month. */
  makeupExpired: number;
};

export type CareMonths = { cells: CareCell[] };

export const CARE_LIST_PAGE_MAX = 200;

function authorizeCare(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  for (const resource of ["attendance", "lesson_reports", "makeup_credits"] as const) authorize(ctx, "read", resource);
  for (const id of branchIds) for (const resource of ["attendance", "lesson_reports", "makeup_credits"] as const) authorize(ctx, "read", resource, id);
}

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

/** Make-up credits waiting at `at` (a timestamptz expression): created before it and not used, expired or cancelled before it. `mc` is the credit. */
const outstandingAt = (at: SQL): SQL =>
  sql`mc.created_at < ${at} and (mc.used_at is null or mc.used_at >= ${at}) and (mc.expired_at is null or mc.expired_at >= ${at}) and (mc.cancelled_at is null or mc.cancelled_at >= ${at})`;

export async function getCareMonths(tx: Tx, ctx: StaffContext, q: Range, now: Date = new Date()): Promise<CareMonths> {
  authorizeCare(ctx, q.branchIds);
  if (q.branchIds.length === 0) return { cells: [] };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const today = todayIn(zone, now);
  const ids = uuidArray(q.branchIds);
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const months = sql`select to_char(d, 'YYYY-MM') as month, (d::timestamp at time zone ${zone}::text) as first_ts,
                            least(((d + interval '1 month')::timestamp at time zone ${zone}::text), ${now.toISOString()}::timestamptz) as end_ts,
                            ((d + interval '1 month')::timestamp at time zone ${zone}::text) as next_ts
                       from generate_series(${`${q.from}-01`}::timestamp, ${`${q.to}-01`}::timestamp, interval '1 month') d`;
  const inRange = sql`s.starts_at >= ((${startDate}::date)::timestamp at time zone ${zone}::text) and s.starts_at < ((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)`;
  const [marks, reports, credits] = await Promise.all([
    run<{ month: string; branch_id: string; marks: number; attended: number }>(
      tx,
      sql`select to_char(s.starts_at at time zone ${zone}::text, 'YYYY-MM') as month, s.branch_id, count(*)::int as marks,
                 (count(*) filter (where a.status in ('present', 'late')))::int as attended
            from class_session s
            join attendance a on a.tenant_id = s.tenant_id and a.class_session_id = s.id
            join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
           where s.tenant_id = ${ctx.tenantId}::uuid and s.branch_id = any(${ids}) and s.status <> 'cancelled' and ${inRange}
             and ce.tag in ('regular', 'makeup')
           group by 1, 2`,
    ),
    run<{ month: string; branch_id: string; days: number; same_day: number }>(
      tx,
      sql`select to_char(s.starts_at at time zone ${zone}::text, 'YYYY-MM') as month, s.branch_id, count(*)::int as days,
                 (count(*) filter (where (lr.created_at at time zone ${zone}::text)::date = (s.starts_at at time zone ${zone}::text)::date))::int as same_day
            from class_session s
            left join lesson_report lr on lr.tenant_id = s.tenant_id and lr.class_session_id = s.id
           where s.tenant_id = ${ctx.tenantId}::uuid and s.branch_id = any(${ids}) and s.status <> 'cancelled' and ${inRange}
             and (s.starts_at at time zone ${zone}::text)::date < ${today}::date
           group by 1, 2`,
    ),
    run<{ month: string; branch_id: string; outstanding: number; expired: number }>(
      tx,
      sql`select m.month, mc.branch_id,
                 (count(*) filter (where ${outstandingAt(sql`m.end_ts`)}))::int as outstanding,
                 (count(*) filter (where mc.expired_at >= m.first_ts and mc.expired_at < m.next_ts))::int as expired
            from (${months}) m
            join makeup_credit mc on mc.tenant_id = ${ctx.tenantId}::uuid and mc.branch_id = any(${ids}) and mc.created_at < m.end_ts
                                 and (mc.expired_at >= m.first_ts or ${outstandingAt(sql`m.end_ts`)})
           group by 1, 2`,
    ),
  ]);
  const cells = new Map<string, CareCell>();
  const cell = (month: string, branchId: string) => {
    const key = `${month}|${branchId}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { month, branchId, marks: 0, attended: 0, reportDays: 0, reportSameDay: 0, makeupOutstanding: 0, makeupExpired: 0 }));
    return c;
  };
  for (const r of marks) {
    const c = cell(r.month, r.branch_id);
    c.marks = r.marks;
    c.attended = r.attended;
  }
  for (const r of reports) {
    const c = cell(r.month, r.branch_id);
    c.reportDays = r.days;
    c.reportSameDay = r.same_day;
  }
  for (const r of credits) {
    const c = cell(r.month, r.branch_id);
    c.makeupOutstanding = r.outstanding;
    c.makeupExpired = r.expired;
  }
  return { cells: [...cells.values()].sort((a, b) => a.month.localeCompare(b.month) || a.branchId.localeCompare(b.branchId)) };
}

// ---- The list behind the make-up figures ---------------------------------------------------------------------------------

export type MakeupCreditListQuery = { branchIds: string[]; month: string; status: "outstanding" | "expired" };
export type MakeupCreditItem = {
  creditId: string;
  branchId: string;
  branchName: string;
  studentId: string;
  /** null: the student is not visible to the caller. */
  studentCode: string | null;
  studentName: string | null;
  /** Local date of the session the student missed. */
  missedOn: string | null;
  classCode: string | null;
  className: string | null;
  /** The credit's status now (`available`, `scheduled`, `used`, `expired`, `cancelled`). */
  status: string;
  /** Local date the credit expires (or expired); null = never. */
  expiresOn: string | null;
};

/**
 * The credits behind `makeupOutstanding` (waiting at the month's end, or now for the current month) or `makeupExpired` (expired in the
 * month), same rules as getCareMonths, so the list's length equals the figure; at most `max`. Names students: the caller writes one
 * `student.list_viewed` entry per load (`recordMakeupCreditListView`).
 */
export async function listMakeupCreditItems(tx: Tx, ctx: StaffContext, q: MakeupCreditListQuery, max: number = CARE_LIST_PAGE_MAX, now: Date = new Date()): Promise<{ items: MakeupCreditItem[]; truncated: boolean }> {
  authorizeCare(ctx, q.branchIds);
  if (q.branchIds.length === 0) return { items: [], truncated: false };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const ids = uuidArray(q.branchIds);
  const { startDate, endExclusiveDate } = monthBounds(q.month, q.month);
  const first = sql`((${startDate}::date)::timestamp at time zone ${zone}::text)`;
  const next = sql`((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)`;
  const end = sql`least(${next}, ${now.toISOString()}::timestamptz)`;
  const where = q.status === "expired" ? sql`mc.expired_at >= ${first} and mc.expired_at < ${next}` : outstandingAt(end);
  const rows = await run<{ id: string; branch_id: string; branch_name: string; student_id: string; student_code: string | null; student_name: string | null; missed_on: string | null; class_code: string | null; class_name: string | null; status: string; expires_on: string | null }>(
    tx,
    sql`select mc.id, mc.branch_id, b.name as branch_name, mc.student_id, st.student_code, st.full_name as student_name,
               to_char(ms.starts_at at time zone ${zone}::text, 'YYYY-MM-DD') as missed_on, c.code as class_code, c.name as class_name, mc.status,
               to_char(coalesce(mc.expired_at, mc.expires_at) at time zone ${zone}::text, 'YYYY-MM-DD') as expires_on
          from makeup_credit mc
          join branch b on b.tenant_id = mc.tenant_id and b.id = mc.branch_id
          left join student st on st.tenant_id = mc.tenant_id and st.id = mc.student_id
          left join class_session ms on ms.tenant_id = mc.tenant_id and ms.id = mc.missed_class_session_id
          left join class c on c.tenant_id = ms.tenant_id and c.id = ms.class_id
         where mc.tenant_id = ${ctx.tenantId}::uuid and mc.branch_id = any(${ids}) and ${where}
         order by b.name, ms.starts_at, st.full_name, mc.id
         limit ${max + 1}`,
  );
  return {
    items: rows.slice(0, max).map(
      (r): MakeupCreditItem => ({ creditId: r.id, branchId: r.branch_id, branchName: r.branch_name, studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name, missedOn: r.missed_on, classCode: r.class_code, className: r.class_name, status: r.status, expiresOn: r.expires_on }),
    ),
    truncated: rows.length > max,
  };
}

/** One `student.list_viewed` entry per load of the credits list (names of minors): `list: "makeup_credits"`, the rows shown, no search. */
export async function recordMakeupCreditListView(tx: Tx, ctx: StaffContext, branchIds: readonly string[], rows: number, request?: PageViewRequest): Promise<void> {
  const one = branchIds.length === 1 ? branchIds[0] : null;
  await auditPageView(tx, request, {
    action: "student.list_viewed",
    entityType: one ? "branch" : "tenant",
    entityId: one ?? ctx.tenantId,
    branchId: one,
    metadata: { rows, searched: false, list: "makeup_credits" },
  });
}
