// Sales dashboard trend (issue #324, slice D; docs/specs/reports.md section 10). Rules:
// - Same visibility as getSalesDashboard (#164): sales read only their own rows (reason `own` for anyone else),
//   branch managers and accountants the rows of their branches, the owner all; HR and teachers get 403 before
//   anything is looked up. Everything runs in the caller's transaction (row-level security).
// - One query per figure for the WHOLE range (six months, or twice the chosen period) (revenue by month, enrolments by month, targets by
//   month), never one per month. Revenue, the enrolment rule and the targets are the month queries of #164 with
//   the month as a grouping column, so the last month equals the dashboard's own figures.
// - Sales: every query is narrowed to the caller, and the branch's own target rows are never read.
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { monthDateBounds, monthOfDate, parseMonth } from "@/features/commission/form";
import { fail, ok, type Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { salesDashboardScope } from "./access";
import { dashboardSchema } from "./params";
import { trendMonths } from "./trend";
import type { DashboardKind, SalesTrend, TrendRow, TrendTarget } from "./types";

export type SalesTrendDeps = {
  tx: Tx;
  now?: () => Date;
  today?: { today: string; timeZone: string };
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];
const lower = (v: unknown): string | null => (typeof v === "string" ? v.toLowerCase() : null);

function vnd(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("sales trend figure is not a safe integer");
  return n;
}

/** The `span` months (default six) ending at `month` (default: the current one), for the caller's branches. */
export async function getSalesTrend(deps: SalesTrendDeps, ctx: PermissionContext, raw: { month?: string; branchId?: string; salesUserId?: string; span?: number } | null | undefined): Promise<Result<SalesTrend>> {
  const { tx } = deps;
  // The role first, so a refused role is a 403 whatever else is wrong with the input.
  const scope = salesDashboardScope(ctx, lower(raw?.branchId), lower(raw?.salesUserId));
  const parsed = dashboardSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { today } = deps.today ?? (await tenantToday(deps, ctx.tenantId));
  let month = monthOfDate(today);
  if (parsed.data.month !== undefined && parsed.data.month !== "") {
    const m = parseMonth(parsed.data.month);
    if (!m) return fail("sales_dashboard.month_invalid");
    month = m;
  }
  const months = trendMonths(month, parsed.data.span);
  const own = scope.ownUserId;
  const branchIds = parsed.data.branchId ? [parsed.data.branchId.toLowerCase()] : scope.branchIds;
  const ids = uuidArray(branchIds);
  const tenant = sql`${ctx.tenantId}::uuid`;
  const from = monthDateBounds(months[0]).from;
  const toExclusive = monthDateBounds(months[months.length - 1]).toExclusive;
  const ownLine = own ? sql`and l.sales_user_id = ${own}::uuid` : sql``;

  // Enrolments counted in each month: the first non-voided payment line per enrolment and salesperson (row 189).
  const enrolRows = await run<{
    month: string;
    branch_id: string;
    sales_user_id: string;
    enrolment_kind: DashboardKind;
    n: number;
  }>(
    tx,
    sql`select to_char(l.earned_on, 'YYYY-MM') as month, l.branch_id, l.sales_user_id, l.enrolment_kind, count(*)::int as n
          from commission_line l
         where l.tenant_id = ${tenant} and l.branch_id = any(${ids})
           and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date
           and l.kind = 'payment' ${ownLine}
           and not exists (select 1 from commission_line v
                            where v.tenant_id = l.tenant_id and v.payment_id = l.payment_id and v.kind = 'payment_void')
           and not exists (select 1 from commission_line p
                            where p.tenant_id = l.tenant_id and p.enrolment_id = l.enrolment_id
                              and p.sales_user_id = l.sales_user_id and p.kind = 'payment'
                              and (p.earned_on, p.created_at, p.id) < (l.earned_on, l.created_at, l.id)
                              and not exists (select 1 from commission_line pv
                                               where pv.tenant_id = p.tenant_id and pv.payment_id = p.payment_id
                                                 and pv.kind = 'payment_void'))
         group by 1, 2, 3, 4`,
  );
  // Revenue by month and kind: every line of the month (voids and refunds are negative lines).
  // Revenue: sum(base_vnd) of the commission lines. Must change together with the card revenue source
  // (getCommissionSummary in service.ts), or the trend and the cards disagree.
  const revenueRows = await run<{
    month: string;
    branch_id: string;
    sales_user_id: string;
    enrolment_kind: DashboardKind;
    revenue: string;
    commission: string;
  }>(
    tx,
    sql`select to_char(l.earned_on, 'YYYY-MM') as month, l.branch_id, l.sales_user_id, l.enrolment_kind, sum(l.base_vnd)::bigint as revenue, sum(l.amount_vnd)::bigint as commission
          from commission_line l
         where l.tenant_id = ${tenant} and l.branch_id = any(${ids})
           and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date ${ownLine}
         group by 1, 2, 3, 4`,
  );
  // Targets of the six months (sales: their own rows only; the branch row is never read for them).
  const targetRows = await run<{
    month: string;
    branch_id: string;
    sales_user_id: string | null;
    revenue: string | null;
    enrolments: number | null;
  }>(
    tx,
    sql`select to_char(t.month, 'YYYY-MM') as month, t.branch_id, t.sales_user_id, t.revenue_target_vnd as revenue, t.enrolment_target as enrolments
          from sales_target t
         where t.tenant_id = ${tenant} and t.branch_id = any(${ids})
           and t.month >= ${from}::date and t.month < ${toExclusive}::date
           ${own ? sql`and t.sales_user_id = ${own}::uuid` : sql``}`,
  );

  const rows = new Map<string, TrendRow>();
  const rowOf = (m: string, branchId: string, salesUserId: string): TrendRow => {
    const key = `${m}|${branchId}|${salesUserId}`;
    let r = rows.get(key);
    if (!r)
      rows.set(
        key,
        (r = {
          month: m,
          branchId,
          salesUserId,
          newEnrolments: 0,
          renewalEnrolments: 0,
          newRevenueVnd: 0,
          renewalRevenueVnd: 0,
          commissionVnd: 0,
        }),
      );
    return r;
  };
  for (const e of enrolRows) {
    const r = rowOf(e.month, e.branch_id, e.sales_user_id);
    if (e.enrolment_kind === "new") r.newEnrolments += e.n;
    else r.renewalEnrolments += e.n;
  }
  for (const e of revenueRows) {
    const r = rowOf(e.month, e.branch_id, e.sales_user_id);
    if (e.enrolment_kind === "new") r.newRevenueVnd += vnd(e.revenue);
    else r.renewalRevenueVnd += vnd(e.revenue);
    r.commissionVnd += vnd(e.commission);
  }
  const targets: TrendTarget[] = targetRows.map((t) => ({
    month: t.month,
    branchId: t.branch_id,
    salesUserId: t.sales_user_id,
    revenueTargetVnd: t.revenue === null ? null : vnd(t.revenue),
    enrolmentTarget: t.enrolments,
  }));
  return ok({ months, rows: [...rows.values()], targets });
}
