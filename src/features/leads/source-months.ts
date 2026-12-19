import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { LeadSourceKey } from "@/db/schema";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";

// Leads created per month, branch and source, for the owner's students and growth overview (issue #157, defaults
// row 382): the sales dashboard's "conversion by source" query (#164, SQL D) with the local month of `created_at`
// as a grouping column. One grouped query for the whole range, read as the caller under row security.
// authorize(read, leads) comes first (role, then each branch). No commission, no person: counts only.

export type LeadSourceCell = {
  month: string;
  branchId: string;
  leadSourceId: string | null;
  systemKey: LeadSourceKey | null;
  name: string | null;
  leads: number;
  enrolled: number;
  lost: number;
};

const uuidArray = (ids: readonly string[]) => sql`array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;

export async function getLeadSourceMonths(tx: Tx, ctx: PermissionContext, q: { branchIds: string[]; from: string; to: string }): Promise<{ cells: LeadSourceCell[] }> {
  authorize(ctx, "read", "leads", null, { entity: { type: "tenant" } });
  for (const id of q.branchIds) authorize(ctx, "read", "leads", id, { entity: { type: "branch", id } });
  const ids = q.branchIds.filter((id) => can(ctx, "read", "leads", id));
  if (ids.length === 0) return { cells: [] };
  const { timeZone } = await tenantToday({ tx }, ctx.tenantId);
  const rows = (await tx.execute(sql`
    select to_char(l.created_at at time zone ${timeZone}::text, 'YYYY-MM') as month, l.branch_id, l.lead_source_id, s.system_key, s.name,
           count(*)::int as leads,
           (count(*) filter (where l.stage = 'enrolled'))::int as enrolled,
           (count(*) filter (where l.stage = 'lost'))::int as lost
      from lead l
      left join lead_source s on s.tenant_id = l.tenant_id and s.id = l.lead_source_id
     where l.tenant_id = ${ctx.tenantId}::uuid and l.branch_id = any(${uuidArray(ids)})
       and l.created_at >= ((${`${q.from}-01`}::date)::timestamp at time zone ${timeZone}::text)
       and l.created_at < ((${`${q.to}-01`}::date + interval '1 month')::timestamp at time zone ${timeZone}::text)
     group by 1, 2, 3, 4, 5
     order by 1, 2`)) as unknown as { month: string; branch_id: string; lead_source_id: string | null; system_key: LeadSourceKey | null; name: string | null; leads: number; enrolled: number; lost: number }[];
  return {
    cells: rows.map((r) => ({ month: r.month, branchId: r.branch_id, leadSourceId: r.lead_source_id, systemKey: r.system_key, name: r.name, leads: r.leads, enrolled: r.enrolled, lost: r.lost })),
  };
}
