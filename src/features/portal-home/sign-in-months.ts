import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { PORTAL_SIGN_IN_AUDIT_ACTIONS } from "@/lib/audit/actions";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { monthBounds } from "@/features/finance-reports/cash-params";
import { tenantTimeZone } from "@/features/teachers/timetable";

// Portal sign-ins per month for the owner's overview (issue #158, architecture.md "Planned: owner teaching and parent figures",
// defaults row 394). Slice B owns the portal. The sign-in code already writes one unrestricted audit entry per successful sign-in
// (`portal.sign_in`, `portal.link_sign_in`, entity = the portal account), so this reads those entries (the partial index of migration
// 0155 serves exactly the two actions) and never the metadata: only the account id (`entity_id`) and the time. A parent or student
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
             ab as (
                select distinct pas.portal_account_id::text as account, st.branch_id
                  from portal_account_student pas
                  join student st on st.tenant_id = pas.tenant_id and st.id = pas.student_id
                 where pas.tenant_id = ${ctx.tenantId}::uuid and st.branch_id = any(${ids}))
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
