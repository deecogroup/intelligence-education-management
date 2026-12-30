import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { allowedBranchIdsFor, authorize, type PermissionContext } from "@/lib/permissions/map";

// Renewal outcomes per month and branch for the owner's students and growth overview (issue #157, defaults
// row 380; architecture.md §4 "Planned: owner students and growth overview"). Slice B owns `renewal`; the
// overview reads only this function. One grouped query for the whole range, read as the caller under row
// security. authorize(read, renewals) comes first (role, then each branch): HR and teachers are refused
// before anything is looked up. Nothing here is money.

export type RenewalOutcomeCell = { month: string; branchId: string; ended: number; renewed: number; lost: number; open: number };
export type RenewalOutcomeQuery = { branchIds: string[]; from: string; to: string };

const uuidArray = (ids: readonly string[]) => sql`array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;

/**
 * A course "ended" in the month of its last day as the renewal list shows it (app_renewal_end_dates, 0180: after
 * pauses), or of the day the renewal reminder started (`due_on`) when it has none. The list's `ended=` filter and
 * app_owner_alert_measures (0181) use the same rule: change all three together. Only courses on the renewal list
 * count and closed renewals are left out. One row per student, branch and month: renewed when any renewal of that
 * set is renewed, else open when any is still due or reminded, else lost. Months without a renewal have no cell
 * (they are zeros).
 */
export async function getRenewalOutcomeMonths(tx: Tx, ctx: PermissionContext, q: RenewalOutcomeQuery): Promise<{ cells: RenewalOutcomeCell[] }> {
  authorize(ctx, "read", "renewals");
  for (const id of q.branchIds) authorize(ctx, "read", "renewals", id);
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "renewals"));
  const ids = q.branchIds.filter((id) => allowed.has(id));
  if (ids.length === 0) return { cells: [] };
  const rows = (await tx.execute(sql`
    select g.branch_id, g.month,
           count(*)::int as ended,
           (count(*) filter (where g.outcome = 'renewed'))::int as renewed,
           (count(*) filter (where g.outcome = 'lost'))::int as lost,
           (count(*) filter (where g.outcome = 'open'))::int as open
      from (select r.branch_id, r.student_id,
                   to_char(coalesce(x.ends_on, r.due_on), 'YYYY-MM') as month,
                   case when bool_or(r.status = 'renewed') then 'renewed'
                        when bool_or(r.status in ('due', 'reminded')) then 'open'
                        else 'lost' end as outcome
              from renewal r
              join enrolment e on e.tenant_id = r.tenant_id and e.id = r.enrolment_id and e.branch_id = r.branch_id
              left join app_renewal_end_dates(array(select o.enrolment_id from renewal o
                                                  where o.tenant_id = app_current_tenant_id() and o.branch_id = any (${uuidArray(ids)}) and o.status <> 'closed')) x on x.enrolment_id = e.id
             where r.tenant_id = app_current_tenant_id() and r.branch_id = any (${uuidArray(ids)}) and r.status <> 'closed'
               and to_char(coalesce(x.ends_on, r.due_on), 'YYYY-MM') between ${q.from} and ${q.to}
             group by r.branch_id, r.student_id, to_char(coalesce(x.ends_on, r.due_on), 'YYYY-MM')) g
     group by g.branch_id, g.month
     order by g.month, g.branch_id`)) as unknown as { branch_id: string; month: string; ended: number; renewed: number; lost: number; open: number }[];
  return { cells: rows.map((r) => ({ month: r.month, branchId: r.branch_id, ended: r.ended, renewed: r.renewed, lost: r.lost, open: r.open })) };
}
