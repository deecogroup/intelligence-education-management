import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { tenant, type Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";

// Discounts given per month and branch (issue #156; architecture.md §4 "Planned: owner money
// overview", defaults row 282). Slice A owns `enrolment_discount`; slice D's overview and #166's
// discount list read it through this one grouped query. A line counts in the month (the tenant's
// calendar) it was saved, and only while it belongs to the enrolment's current price revision: a
// superseded revision's lines are not discounts any more. A cancelled enrolment's lines still
// count (the discount was given). Owner, branch managers and accountants of the branch only
// (`finance_reports`): authorize first, then row security (the tuition family) again.
// Since migration 0148 (#148) a line is a promotion line or a voucher line; both count here (the
// query never joins `promotion`), as defaults row 282 says once vouchers are saved as lines. A
// split by type (#166) groups on `promotion_id is not null` / `voucher_id is not null`.

export type DiscountMonthCell = { month: string; branchId: string; lineCount: number; discountVnd: number };
export type DiscountMonths = { from: string; to: string; cells: DiscountMonthCell[] };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const nextMonth = (m: string): string => {
  const [y, mo] = m.split("-").map(Number);
  const idx = y * 12 + mo;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/**
 * Discount lines per month and branch for `from`..`to` (both `YYYY-MM`, inclusive). One grouped
 * query for the whole range; months and branches without lines are simply absent (the caller reads
 * them as 0). The month edges are midnights of the tenant's calendar, as the cash report's.
 */
export async function getDiscountMonths(tx: Tx, ctx: StaffContext, q: { branchIds: string[]; from: string; to: string }): Promise<DiscountMonths> {
  // The role first, so an empty branch list never turns a refusal into an empty answer.
  authorize(ctx, "read", "finance_reports");
  for (const id of q.branchIds) authorize(ctx, "read", "finance_reports", id);
  if (!MONTH.test(q.from) || !MONTH.test(q.to) || q.from > q.to) throw new RangeError("discount months: bad range");
  if (q.branchIds.length === 0) return { from: q.from, to: q.to, cells: [] };
  const [row] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, ctx.tenantId));
  const zone = row?.tz ?? "Asia/Ho_Chi_Minh";
  const lo = sql`(${`${q.from}-01`}::date)::timestamp at time zone ${zone}::text`;
  const hi = sql`(${`${nextMonth(q.to)}-01`}::date)::timestamp at time zone ${zone}::text`;
  const rows = (await tx.execute(
    sql`select d.branch_id, to_char(d.created_at at time zone ${zone}::text, 'YYYY-MM') as month, count(*)::int as n, coalesce(sum(d.amount_vnd), 0)::text as amt
          from enrolment_discount d
         where d.tenant_id = ${ctx.tenantId}::uuid and d.branch_id = any(${uuidArray(q.branchIds)})
           and d.created_at >= ${lo} and d.created_at < ${hi}
           and d.price_revision = (select max(p.revision) from enrolment_price p where p.tenant_id = d.tenant_id and p.enrolment_id = d.enrolment_id)
         group by 1, 2
         order by 2, 1`,
  )) as unknown as { branch_id: string; month: string; n: number; amt: string }[];
  return { from: q.from, to: q.to, cells: rows.map((r) => ({ month: r.month, branchId: r.branch_id, lineCount: r.n, discountVnd: Number(r.amt) })) };
}
