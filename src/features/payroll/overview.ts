// Read side of the payroll charts (issue #326): the latest calculated periods with their statements' aggregates, as
// the caller reads them. One grouped query for the whole range (never one per period), run as the same user as the
// period list: the same permission check, and only the branches the caller may read (a branch manager never sees, or
// is summed with, another branch). Read only, not audited (aggregates, like the period list).
import { sql } from "drizzle-orm";
import type { PayrollPeriodStatus, PayStatementStatus } from "@/db";
import { ok, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, type PermissionContext } from "@/lib/permissions/map";
import { authorizePayroll } from "./access";
import { summarizePeriods, type OverviewRow, type PeriodSummary } from "./overview-model";
import { inUuids, type PayrollDeps } from "./service";

type Row = { period_id: string; starts_on: string; ends_on: string; period_status: PayrollPeriodStatus; branch_id: string; branch_name: string; teacher_id: string; status: PayStatementStatus; taught: number; unpriced: number; total: string };

/**
 * The newest `limit` periods that have at least one statement the caller reads (periods not yet calculated are left
 * out), starting at `upTo` (a period start date, inclusive) when given; newest first.
 */
export async function listPayrollOverview(deps: PayrollDeps, ctx: PermissionContext, input: { limit: number; upTo?: string }): Promise<Result<PeriodSummary[]>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const readable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  const upTo = input.upTo ?? null;
  const rows = await tx.execute<Row>(sql`
    with chosen as (
      select p.id, p.tenant_id, p.starts_on, p.ends_on, p.status
      from payroll_period p
      where (${upTo}::date is null or p.starts_on <= ${upTo}::date)
        and exists (select 1 from pay_statement x where x.tenant_id = p.tenant_id and x.period_id = p.id and x.branch_id in (${inUuids(readable)}))
      order by p.starts_on desc
      limit ${input.limit}
    )
    select c.id as period_id, c.starts_on::text as starts_on, c.ends_on::text as ends_on, c.status as period_status,
           s.branch_id, b.name as branch_name, s.teacher_id, s.status,
           count(l.id) filter (where l.kind = 'session')::int as taught,
           count(l.id) filter (where l.kind = 'session' and l.amount_vnd is null)::int as unpriced,
           coalesce(sum(l.amount_vnd), 0)::text as total
    from chosen c
    join pay_statement s on s.tenant_id = c.tenant_id and s.period_id = c.id and s.branch_id in (${inUuids(readable)})
    join branch b on b.tenant_id = s.tenant_id and b.id = s.branch_id
    left join pay_statement_line l on l.tenant_id = s.tenant_id and l.statement_id = s.id
    group by c.id, c.starts_on, c.ends_on, c.status, s.id, b.name`);
  const mapped: OverviewRow[] = rows.map((r) => ({
    periodId: r.period_id,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    periodStatus: r.period_status,
    branchId: r.branch_id,
    branchName: r.branch_name,
    teacherId: r.teacher_id,
    status: r.status,
    taughtLineCount: r.taught,
    unpricedLineCount: r.unpriced,
    totalVnd: Number(r.total),
  }));
  return ok(summarizePeriods(mapped));
}
