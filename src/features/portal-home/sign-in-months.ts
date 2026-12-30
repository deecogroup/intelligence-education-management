import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { auditPageView, type PageViewRequest } from "@/lib/audit";
import { PORTAL_SIGN_IN_AUDIT_ACTIONS } from "@/lib/audit/actions";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { monthBounds } from "@/features/finance-reports/cash-params";
import { tenantTimeZone } from "@/features/teachers/timetable";

// Portal sign-ins per month for the owner's overview (issue #158, architecture.md "Planned: owner teaching and parent figures",
// defaults row 397). Slice B owns the portal. The sign-in code already writes one unrestricted audit entry per successful sign-in
// (`portal.sign_in`, `portal.link_sign_in`, entity = the portal account), so this reads those entries (the partial index of migration
// 0156 serves exactly the two actions) and never the metadata: only the account id (`entity_id`) and the time. A parent or student
// account counts at the branch of each student it is linked to today, and once in the combined total. Authorizes `students` (the
// role, then each branch) first and reads as the caller under row security. One grouped query for the whole range.

export type Range = { branchIds: string[]; from: string; to: string };

export type PortalSignInMonths = {
  cells: { month: string; branchId: string; accounts: number; signIns: number }[];
  /** Distinct accounts across the branches asked for (an account with children at two branches once), and all their sign-ins. */
  combined: { month: string; accounts: number; signIns: number }[];
};

function authorizePortal(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  authorize(ctx, "read", "students");
  for (const id of branchIds) authorize(ctx, "read", "students", id);
}

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

// The action list is inlined as literals (constants of this code base, never user input) so the planner can prove the partial index's
// predicate; bind parameters would not let it.
const ACTIONS = sql.raw(PORTAL_SIGN_IN_AUDIT_ACTIONS.map((a) => `'${a}'`).join(", "));

/** The accounts linked today to a student of these branches, once per branch. The figure and its list share it. */
const accountBranches = (tenantId: string, ids: SQL): SQL => sql`
                select distinct pas.portal_account_id::text as account, st.branch_id
                  from portal_account_student pas
                  join student st on st.tenant_id = pas.tenant_id and st.id = pas.student_id
                 where pas.tenant_id = ${tenantId}::uuid and st.branch_id = any(${ids})`;

export async function getPortalSignInMonths(tx: Tx, ctx: StaffContext, q: Range): Promise<PortalSignInMonths> {
  authorizePortal(ctx, q.branchIds);
  if (q.branchIds.length === 0) return { cells: [], combined: [] };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const ids = uuidArray(q.branchIds);
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const rows = (await tx.execute(
    sql`with e as (
                select to_char(a.occurred_at at time zone ${zone}::text, 'YYYY-MM') as month, a.entity_id, count(*)::int as n
                  from audit_log a
                 where a.tenant_id = ${ctx.tenantId}::uuid and a.action in (${ACTIONS})
                   and a.occurred_at >= ((${startDate}::date)::timestamp at time zone ${zone}::text)
                   and a.occurred_at < ((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)
                 group by 1, 2),
             ab as (${accountBranches(ctx.tenantId, ids)})
        select e.month, ab.branch_id, count(*)::int as accounts, sum(e.n)::int as sign_ins
          from e join ab on ab.account = e.entity_id
         group by e.month, ab.branch_id
        union all
        select e.month, null, count(*)::int, sum(e.n)::int
          from e where exists (select 1 from ab where ab.account = e.entity_id)
         group by e.month`,
  )) as unknown as { month: string; branch_id: string | null; accounts: number; sign_ins: number }[];
  const cells: PortalSignInMonths["cells"] = [];
  const combined: PortalSignInMonths["combined"] = [];
  for (const r of rows) {
    if (r.branch_id === null) combined.push({ month: r.month, accounts: r.accounts, signIns: r.sign_ins });
    else cells.push({ month: r.month, branchId: r.branch_id, accounts: r.accounts, signIns: r.sign_ins });
  }
  return { cells: cells.sort((a, b) => a.month.localeCompare(b.month) || a.branchId.localeCompare(b.branchId)), combined: combined.sort((a, b) => a.month.localeCompare(b.month)) };
}

export const PORTAL_SIGN_IN_LIST_PAGE_SIZE = 50;

export type PortalSignInItem = {
  /** For the row key only. */
  accountId: string;
  /** Null when the caller can no longer read who holds the login (a parent since unlinked from the child): say so in words. */
  holder: { kind: "guardian" | "student"; fullName: string } | null;
  /** The login's students at the branches asked for, by name. Children elsewhere are left out and not hinted at. */
  students: { studentId: string; studentCode: string; fullName: string; branchId: string; branchName: string }[];
  /** Sign-ins of the month (all of the login's, as the combined figure counts them). */
  signIns: number;
  /** The last sign-in of that month, ISO UTC; show it in the center's time zone. */
  lastSignInAt: string;
};
export type PortalSignInList = { items: PortalSignInItem[]; total: number; page: number; pageSize: number };

/**
 * The logins behind the portal sign-ins figure of one month (issue #514, defaults row 504): one row per login, so `total` equals
 * `accounts` of the same month and branches (the branch's cell, or `combined`). Latest sign-in first, 50 a page; a page past the end
 * gives the last page. Never a phone, an address, a device or how they signed in. Names students: the caller writes one
 * `student.list_viewed` entry per load (`recordPortalSignInListView`). The page authorizes `finance_reports` first, as the figure's
 * page does: `students` alone would let sales in.
 */
export async function listPortalSignIns(tx: Tx, ctx: StaffContext, q: { branchIds: string[]; month: string; page?: number }, pageSize: number = PORTAL_SIGN_IN_LIST_PAGE_SIZE): Promise<PortalSignInList> {
  authorizePortal(ctx, q.branchIds);
  const page = Math.max(1, Math.trunc(q.page ?? 1) || 1);
  if (q.branchIds.length === 0) return { items: [], total: 0, page: 1, pageSize };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const ids = uuidArray(q.branchIds);
  const { startDate, endExclusiveDate } = monthBounds(q.month, q.month);
  const run = async <T>(query: SQL) => (await tx.execute(query)) as unknown as T[];
  const accounts = sql`select a.entity_id, count(*)::int as n, max(a.occurred_at) as last_at
                         from audit_log a
                        where a.tenant_id = ${ctx.tenantId}::uuid and a.action in (${ACTIONS})
                          and a.occurred_at >= ((${startDate}::date)::timestamp at time zone ${zone}::text)
                          and a.occurred_at < ((${endExclusiveDate}::date)::timestamp at time zone ${zone}::text)
                          and a.entity_id in (select ab.account from (${accountBranches(ctx.tenantId, ids)}) ab)
                        group by a.entity_id`;
  const [{ total }] = await run<{ total: number }>(sql`select count(*)::int as total from (${accounts}) e`);
  const shown = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  if (total === 0) return { items: [], total, page: shown, pageSize };
  const rows = await run<{ account: string; n: number; last_at: Date | string; kind: "guardian" | "student" | null; name: string | null }>(
    sql`select e.entity_id as account, e.n, e.last_at, pa.kind, coalesce(g.full_name, hs.full_name) as name
          from (${accounts}) e
          left join portal_account pa on pa.tenant_id = ${ctx.tenantId}::uuid and pa.id::text = e.entity_id
          left join guardian g on g.tenant_id = pa.tenant_id and g.id = pa.guardian_id
          left join student hs on hs.tenant_id = pa.tenant_id and hs.id = pa.student_id
         order by e.last_at desc, e.entity_id
         limit ${pageSize} offset ${(shown - 1) * pageSize}`,
  );
  const students = await run<{ account: string; id: string; code: string; name: string; branch_id: string; branch_name: string }>(
    sql`select pas.portal_account_id::text as account, st.id, st.student_code as code, st.full_name as name, b.id as branch_id, b.name as branch_name
          from portal_account_student pas
          join student st on st.tenant_id = pas.tenant_id and st.id = pas.student_id
          join branch b on b.tenant_id = st.tenant_id and b.id = st.branch_id
         where pas.tenant_id = ${ctx.tenantId}::uuid and pas.portal_account_id = any(${uuidArray(rows.map((r) => r.account))})
           and st.branch_id = any(${ids})
         order by st.full_name, st.id`,
  );
  const byAccount = new Map<string, PortalSignInItem["students"]>();
  for (const s of students) {
    const list = byAccount.get(s.account) ?? [];
    list.push({ studentId: s.id, studentCode: s.code, fullName: s.name, branchId: s.branch_id, branchName: s.branch_name });
    byAccount.set(s.account, list);
  }
  return {
    items: rows.map((r) => ({
      accountId: r.account,
      holder: r.kind !== null && r.name !== null ? { kind: r.kind, fullName: r.name } : null,
      students: byAccount.get(r.account) ?? [],
      signIns: r.n,
      lastSignInAt: new Date(r.last_at).toISOString(),
    })),
    total,
    page: shown,
    pageSize,
  };
}

/** One `student.list_viewed` entry per load of the list (names of minors): `list: "portal_sign_ins"` and the rows shown, no names. */
export async function recordPortalSignInListView(tx: Tx, ctx: StaffContext, branchIds: readonly string[], rows: number, request?: PageViewRequest): Promise<void> {
  const one = branchIds.length === 1 ? branchIds[0] : null;
  await auditPageView(tx, request, {
    action: "student.list_viewed",
    entityType: one ? "branch" : "tenant",
    entityId: one ?? ctx.tenantId,
    branchId: one,
    metadata: { rows, searched: false, list: "portal_sign_ins" },
  });
}
