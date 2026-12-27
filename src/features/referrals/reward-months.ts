import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";

// Referral rewards given per branch and local month (issue #159, ADR 0024 section 1). One grouped query as
// the caller (row security scopes branches). Counted by the local month of `rewarded_at`, not of the
// recording. A gift without a value is counted (`unvaluedCount`) and adds 0 to `rewardVnd`.
// Shown on the teaching margin page, never deducted. Months and branches without a reward are absent.
export type ReferralRewardCell = {
  month: string;
  branchId: string;
  rewardCount: number;
  rewardVnd: number;
  unvaluedCount: number;
};
export type ReferralRewardMonths = {
  from: string;
  to: string;
  cells: ReferralRewardCell[];
};

const querySchema = z.object({
  branchIds: z.array(z.uuid()).max(1000),
  from: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  to: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

const nextMonth = (m: string): string => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

export async function getReferralRewardMonths(
  tx: Tx,
  ctx: StaffContext,
  q: { branchIds: string[]; from: string; to: string },
): Promise<ReferralRewardMonths> {
  // The role first, so an empty branch list never turns a refusal into an empty answer.
  authorize(ctx, "read", "finance_reports");
  for (const id of q.branchIds) authorize(ctx, "read", "finance_reports", id);
  const query = querySchema.parse(q);
  if (query.branchIds.length === 0)
    return { from: q.from, to: q.to, cells: [] };
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const lo = sql`(${`${query.from}-01`}::date)::timestamp at time zone ${zone}::text`;
  const hi = sql`(${`${nextMonth(query.to)}-01`}::date)::timestamp at time zone ${zone}::text`;
  const rows = (await tx.execute(
    sql`select r.branch_id, to_char(r.rewarded_at at time zone ${zone}::text, 'YYYY-MM') as month, count(*)::int as n,
               coalesce(sum(r.reward_value_vnd), 0)::text as amt, (count(*) filter (where r.reward_value_vnd is null))::int as unvalued
          from referral r
         where r.tenant_id = ${ctx.tenantId}::uuid and r.status = 'rewarded' and r.branch_id = any(${uuidArray(query.branchIds)})
           and r.rewarded_at >= ${lo} and r.rewarded_at < ${hi}
         group by 1, 2
         order by 2, 1`,
  )) as unknown as {
    branch_id: string;
    month: string;
    n: number;
    amt: string;
    unvalued: number;
  }[];
  return {
    from: q.from,
    to: q.to,
    cells: rows.map((r) => ({
      month: r.month,
      branchId: r.branch_id,
      rewardCount: r.n,
      rewardVnd: Number(r.amt),
      unvaluedCount: r.unvalued,
    })),
  };
}
