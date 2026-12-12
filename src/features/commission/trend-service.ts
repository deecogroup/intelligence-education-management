// Commission overview trend (issue #325, slice D; docs/specs/reports.md section 10). Rules:
// - Same visibility as getCommissionSummary (#152): sales read only their own lines (and only their own APPROVED
//   statements: a draft statement is invisible to them in the database and is also filtered out here), branch
//   managers and accountants the rows of their branches, the owner all; HR and teachers get 403 (ForbiddenError,
//   audited by the entry point) before anything is looked up. Everything runs in the caller's transaction.
// - Three queries for the WHOLE range of six months (lines by month, branch, person and status; statements by month,
//   branch and status), never one per month. Lines are the month queries of #152 with the month as a grouping
//   column, so the last month equals the summary's totals to the dong.
// - Sales: lines are summed per month and branch with no person column, and the statement query is narrowed to their
//   own approved statements, so nothing of a colleague (id, amount) and no draft amount is ever read.
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { fail, ok, type Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { commissionScope } from "./access";
import { monthDateBounds, monthOfDate, parseMonth, summarySchema } from "./form";
import type { CommissionStage } from "./series";
import { TREND_MONTHS, trendMonths, type CommissionTrend, type TrendLineRow, type TrendStatementRow } from "./trend";

export type CommissionTrendDeps = { tx: Tx; now?: () => Date; today?: { today: string; timeZone: string } };

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

function vnd(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("commission trend figure is not a safe integer");
  return n;
}

/** The six months ending at `month` (default: the current one), for the caller's branches (or the one asked for). */
export async function getCommissionTrend(deps: CommissionTrendDeps, ctx: PermissionContext, raw: unknown): Promise<Result<CommissionTrend>> {
  const { tx } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  // The role first, so a refused role is a 403 whatever else is wrong with the input.
  const scope = commissionScope(ctx, typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  const parsed = summarySchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { today } = deps.today ?? (await tenantToday(deps, ctx.tenantId));
  let month = monthOfDate(today);
  if (parsed.data.month !== undefined && parsed.data.month !== "") {
    const m = parseMonth(parsed.data.month);
    if (!m) return fail("commission.month_invalid");
    month = m;
  }
  const months = trendMonths(month, parsed.data.span ?? TREND_MONTHS);
  const own = scope.ownUserId;
  const branchIds = parsed.data.branchId ? [parsed.data.branchId.toLowerCase()] : scope.branchIds;
  const ids = uuidArray(branchIds);
  const tenant = sql`${ctx.tenantId}::uuid`;
  const from = monthDateBounds(months[0]).from;
  const toExclusive = monthDateBounds(months[months.length - 1]).toExclusive;

  let lines: TrendLineRow[];
  if (own) {
    const rows = await run<{ month: string; branch_id: string; base: string; amount: string; n: number }>(
      tx,
      sql`select to_char(l.earned_on, 'YYYY-MM') as month, l.branch_id, sum(l.base_vnd)::bigint as base, sum(l.amount_vnd)::bigint as amount, count(*)::int as n
            from commission_line l
           where l.tenant_id = ${tenant} and l.branch_id = any(${ids}) and l.sales_user_id = ${own}::uuid
             and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date
           group by 1, 2`,
    );
    lines = rows.map((r) => ({ month: r.month, branchId: r.branch_id, salesUserId: null, stage: "own", baseVnd: vnd(r.base), amountVnd: vnd(r.amount), lineCount: Number(r.n) }));
  } else {
    // A line on no statement is "unfiled"; otherwise the status of its statement (a manager reads every status).
    const rows = await run<{ month: string; branch_id: string; sales_user_id: string; stage: CommissionStage; base: string; amount: string; n: number }>(
      tx,
      sql`select to_char(l.earned_on, 'YYYY-MM') as month, l.branch_id, l.sales_user_id,
                 case when st.id is null then 'unfiled' else st.status::text end as stage,
                 sum(l.base_vnd)::bigint as base, sum(l.amount_vnd)::bigint as amount, count(*)::int as n
            from commission_line l
            left join commission_statement st on st.tenant_id = l.tenant_id and st.id = l.statement_id
           where l.tenant_id = ${tenant} and l.branch_id = any(${ids})
             and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date
           group by 1, 2, 3, 4`,
    );
    lines = rows.map((r) => ({ month: r.month, branchId: r.branch_id, salesUserId: r.sales_user_id, stage: r.stage, baseVnd: vnd(r.base), amountVnd: vnd(r.amount), lineCount: Number(r.n) }));
  }

  // Statements by statement month: one total per statement (lines plus tier bonus), then summed per month, branch and status.
  const statementRows = await run<{ month: string; branch_id: string; status: "draft" | "approved"; n: number; tier: string; total: string }>(
    tx,
    sql`with s as (
          select st.id, st.period_month, st.branch_id, st.status::text as status, st.tier_bonus_vnd as tier,
                 coalesce(sum(l.amount_vnd), 0) as lines_total
            from commission_statement st
            left join commission_line l on l.tenant_id = st.tenant_id and l.statement_id = st.id
           where st.tenant_id = ${tenant} and st.branch_id = any(${ids})
             and st.period_month >= ${from}::date and st.period_month < ${toExclusive}::date
             ${own ? sql`and st.sales_user_id = ${own}::uuid and st.status = 'approved'` : sql``}
           group by st.id)
        select to_char(period_month, 'YYYY-MM') as month, branch_id, status, count(*)::int as n,
               sum(tier)::bigint as tier, sum(lines_total + tier)::bigint as total
          from s group by 1, 2, 3`,
  );
  const statements: TrendStatementRow[] = statementRows.map((r) => ({
    month: r.month,
    branchId: r.branch_id,
    status: r.status,
    statementCount: Number(r.n),
    tierBonusVnd: vnd(r.tier),
    totalVnd: vnd(r.total),
  }));
  return ok({ months, lines, statements });
}
