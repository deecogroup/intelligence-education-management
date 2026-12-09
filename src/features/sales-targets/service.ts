// Monthly sales targets (issue #150, slice D; architecture.md "Migrated: sales targets"; defaults rows
// 34, 67, 141, 186-188). Rules:
// - Who: the owner sets and clears targets; branch managers only at their own branches and only while
//   `sales.targets_branch_manager_edit` is on (authorizeSalesTargetWrite). Owner, branch managers and
//   accountants read their branches; sales read only their own rows, never the branch target. HR and
//   teachers get 403 (ForbiddenError, audited by the entry point) before anything is parsed or looked up.
// - Runs in the caller's transaction (row-level security as the caller); never the system actor.
// - AC2 (row 67): the branch total is derived figure by figure: the branch row's figure when set,
//   otherwise the sum of the people's figures.
// - "Revenue so far" is the money credited to the salesperson that month, from getCommissionSummary
//   (row 188). Enrolments so far are not shown. Targets feed nothing else: commission, tiers and
//   statements never read them.
// - A row has a `version` (optimistic check): a change or clear of a stale version is `stale`.
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/features/students/service";
import { monthOfDate, parseMonth } from "@/features/commission/form";
import { getCommissionSummary, type CommissionSummary } from "@/features/commission/service";
import { authorizeSalesTargetWrite, branchManagersMaySetTargets, salesTargetScope } from "./access";
import { branchTotals, clearSchema, listSchema, monthInWindow, setSchema, specificCode, type SalesTargetFigures } from "./form";

export type { SalesTargetFigures };
/**
 * `today` and `summary` let a caller that already holds the tenant's date and the month's commission
 * summary (same month and branch filter as the list) pass them in instead of reading them again.
 */
export type SalesTargetDeps = {
  tx: Tx;
  request?: AuditRequest;
  now?: () => Date;
  today?: { today: string; timeZone: string };
  summary?: CommissionSummary;
};

export type SalesTargetRow = SalesTargetFigures & {
  /** null = no row yet (a person without a target). */
  id: string | null;
  salesUserId: string;
  salesName: string;
  role: "owner" | "branch_manager" | "sales";
  /** false = no longer active or no longer at the branch, shown only because a target exists. */
  current: boolean;
  version: number | null;
  /** Money credited this month (commission base), from getCommissionSummary. */
  actualRevenueVnd: number | null;
};

export type BranchTargets = {
  branchId: string;
  branchName: string;
  /** Present only for owner, branch managers and accountants (sales never read the branch row). */
  branch: null | {
    id: string | null;
    version: number | null;
    set: SalesTargetFigures;
    derived: SalesTargetFigures;
    effective: SalesTargetFigures;
    actualRevenueVnd: number | null;
  };
  people: SalesTargetRow[];
  /** The caller may set targets at this branch (owner; branch manager with the setting on). */
  canEdit: boolean;
};

export type SalesTargetsMonth = { month: string; branches: BranchTargets[] };

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

function vnd(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("sales target figure is not a safe integer");
  return n;
}
const vndOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : vnd(value));

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const lower = (v: unknown): string | null => (typeof v === "string" ? v.toLowerCase() : null);

type RoleName = SalesTargetRow["role"];

// ---------------------------------------------------------------------------------------------

/** The month's targets per branch, with the people of each branch and the branch total. */
export async function listSalesTargets(deps: SalesTargetDeps, ctx: PermissionContext, raw: unknown): Promise<Result<SalesTargetsMonth>> {
  const { tx } = deps;
  const branchRaw = lower((raw as { branchId?: unknown } | null | undefined)?.branchId);
  // The role first, so a refused role is a 403 whatever else is wrong with the input.
  const scope = salesTargetScope(ctx, branchRaw);
  const parsed = listSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { today } = deps.today ?? (await tenantToday(deps, ctx.tenantId));
  const currentMonth = monthOfDate(today);
  let month = currentMonth;
  if (parsed.data.month !== undefined && parsed.data.month !== "") {
    const m = parseMonth(parsed.data.month);
    if (!m) return fail("sales_target.month_invalid");
    month = m;
  }
  const monthDate = `${month}-01`;
  const branchIds = parsed.data.branchId ? [parsed.data.branchId.toLowerCase()] : scope.branchIds;
  const own = scope.ownUserId;

  const branches = await run<{ id: string; name: string }>(tx, sql`select id, name from branch where tenant_id = ${ctx.tenantId}::uuid and id = any(${uuidArray(branchIds)}) order by name, id`);
  const targetRows = await run<{ id: string; branch_id: string; sales_user_id: string | null; revenue: string | null; enrolments: number | null; version: number }>(
    tx,
    sql`select id, branch_id, sales_user_id, revenue_target_vnd as revenue, enrolment_target as enrolments, version
          from sales_target
         where tenant_id = ${ctx.tenantId}::uuid and month = ${monthDate}::date and branch_id = any(${uuidArray(branchIds)})
           ${own ? sql`and sales_user_id = ${own}::uuid` : sql``}`,
  );
  // Active salespeople and branch managers assigned to the branches (the people a target may name).
  const eligible = await run<{ branch_id: string; id: string; full_name: string; role: RoleName }>(
    tx,
    sql`select ub.branch_id, u.id, u.full_name, u.role
          from user_branch ub
          join app_user u on u.tenant_id = ub.tenant_id and u.id = ub.user_id
         where ub.tenant_id = ${ctx.tenantId}::uuid and ub.branch_id = any(${uuidArray(branchIds)})
           and u.status = 'active' and u.role in ('sales', 'branch_manager') ${own ? sql`and u.id = ${own}::uuid` : sql``}`,
  );
  // The owner sees themselves under every branch, to set their own target (never shown to anyone else).
  if (ctx.role === "owner") {
    const [me] = await run<{ id: string; full_name: string; role: RoleName }>(
      tx,
      sql`select id, full_name, role from app_user where tenant_id = ${ctx.tenantId}::uuid and id = ${ctx.userId}::uuid and status = 'active' and role = 'owner'`,
    );
    if (me) for (const b of branches) eligible.push({ branch_id: b.id, id: me.id, full_name: me.full_name, role: me.role });
  }
  const targetPeopleIds = [...new Set(targetRows.map((r) => r.sales_user_id).filter((v): v is string => v !== null))];
  const targetPeople = targetPeopleIds.length
    ? await run<{ id: string; full_name: string; role: RoleName; status: string }>(
        tx,
        sql`select id, full_name, role, status from app_user where tenant_id = ${ctx.tenantId}::uuid and id = any(${uuidArray(targetPeopleIds)})`,
      )
    : [];
  const personById = new Map(targetPeople.map((p) => [p.id, p]));

  // Money credited so far, from the commission read side (sales: their own rows only).
  const summary = deps.summary
    ? ok(deps.summary)
    : await getCommissionSummary({ tx, now: deps.now, today: deps.today }, ctx, { month, ...(parsed.data.branchId ? { branchId: parsed.data.branchId } : {}) });
  if (!summary.ok) return summary;
  const actualBy = new Map<string, number>();
  const branchActual = new Map<string, number>();
  for (const r of summary.data.rows) {
    actualBy.set(`${r.branchId}:${r.salesUserId}`, r.baseVnd);
    branchActual.set(r.branchId, (branchActual.get(r.branchId) ?? 0) + r.baseVnd);
  }

  const mayBmEdit = ctx.role === "branch_manager" ? await branchManagersMaySetTargets(tx) : false;
  const result: BranchTargets[] = branches.map((b) => {
    const mine = targetRows.filter((r) => r.branch_id === b.id);
    const people = new Map<string, SalesTargetRow>();
    for (const e of eligible.filter((x) => x.branch_id === b.id)) {
      people.set(e.id, {
        id: null,
        salesUserId: e.id,
        salesName: e.full_name,
        role: e.role,
        current: true,
        revenueTargetVnd: null,
        enrolmentTarget: null,
        version: null,
        actualRevenueVnd: actualBy.get(`${b.id}:${e.id}`) ?? 0,
      });
    }
    let branchRow: (typeof mine)[number] | null = null;
    for (const r of mine) {
      if (r.sales_user_id === null) {
        branchRow = r;
        continue;
      }
      const person = personById.get(r.sales_user_id);
      const existing = people.get(r.sales_user_id);
      const row: SalesTargetRow = existing ?? {
        id: null,
        salesUserId: r.sales_user_id,
        salesName: person?.full_name ?? "",
        role: person?.role ?? "sales",
        // An owner who is given a target is current while active; anyone else only when still assigned (listed above).
        current: person?.role === "owner" && person.status === "active",
        revenueTargetVnd: null,
        enrolmentTarget: null,
        version: null,
        actualRevenueVnd: actualBy.get(`${b.id}:${r.sales_user_id}`) ?? 0,
      };
      row.id = r.id;
      row.revenueTargetVnd = vndOrNull(r.revenue);
      row.enrolmentTarget = r.enrolments;
      row.version = r.version;
      people.set(r.sales_user_id, row);
    }
    const list = [...people.values()].sort((a, c) => a.salesName.localeCompare(c.salesName, "vi") || a.salesUserId.localeCompare(c.salesUserId));
    const canEdit = ctx.role === "owner" ? true : ctx.role === "branch_manager" ? mayBmEdit && ctx.branchIds.includes(b.id) : false;
    let branch: BranchTargets["branch"] = null;
    if (!own) {
      const set: SalesTargetFigures = { revenueTargetVnd: vndOrNull(branchRow?.revenue), enrolmentTarget: branchRow?.enrolments ?? null };
      const totals = branchTotals(set, list);
      branch = { id: branchRow?.id ?? null, version: branchRow?.version ?? null, set, ...totals, actualRevenueVnd: branchActual.get(b.id) ?? 0 };
    }
    return { branchId: b.id, branchName: b.name, branch, people: list, canEdit };
  });
  return ok({ month, branches: result });
}

// ---------------------------------------------------------------------------------------------

const personWhere = (branchId: string, monthDate: string, salesUserId: string | null): SQL =>
  sql`branch_id = ${branchId}::uuid and month = ${monthDate}::date and sales_user_id is not distinct from ${salesUserId}::uuid`;

/** Sets (creates or changes) a target. `version` null = expect no row yet. */
export async function setSalesTarget(deps: SalesTargetDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; version: number; created: boolean }>> {
  const { tx, request } = deps;
  const branchRaw = lower((raw as { branchId?: unknown } | null | undefined)?.branchId);
  await authorizeSalesTargetWrite(tx, ctx, branchRaw);
  const parsed = setSchema.safeParse(raw);
  if (!parsed.success) return fail(specificCode(parsed.error) ?? "validation.invalid");
  const d = parsed.data;
  const branchId = d.branchId.toLowerCase();
  const salesUserId = d.salesUserId?.toLowerCase() ?? null;
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (!monthInWindow(d.month, monthOfDate(today))) return fail("sales_target.month_invalid");
  const monthDate = `${d.month}-01`;
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "sales_targets", branchId, reason: "role", entity: { type: "branch", id: branchId } });

  try {
    return await tx.transaction(async (sp): Promise<Result<{ id: string; version: number; created: boolean }>> => {
      if (d.version === null) {
        if (salesUserId !== null) {
          const [person] = await run<{ ok: boolean }>(
            sp,
            sql`select true as ok from app_user u
                 where u.tenant_id = ${ctx.tenantId}::uuid and u.id = ${salesUserId}::uuid and u.status = 'active'
                   and (u.role = 'owner'
                        or (u.role in ('sales', 'branch_manager')
                            and exists (select 1 from user_branch ub where ub.tenant_id = u.tenant_id and ub.user_id = u.id and ub.branch_id = ${branchId}::uuid)))`,
          );
          if (!person) return fail("sales_target.person_not_eligible");
        }
        const [row] = await run<{ id: string; version: number }>(
          sp,
          sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target)
              values (${ctx.tenantId}::uuid, ${branchId}::uuid, ${monthDate}::date, ${salesUserId}::uuid, ${d.revenueTargetVnd}::bigint, ${d.enrolmentTarget}::integer)
              returning id, version`,
        );
        await writeAudit(sp, {
          action: "sales_target.set",
          entityType: "sales_target",
          entityId: row.id,
          branchId,
          metadata: {
            month: monthDate,
            salesUserId,
            created: true,
            revenueTargetVnd: d.revenueTargetVnd,
            enrolmentTarget: d.enrolmentTarget,
            previousRevenueTargetVnd: null,
            previousEnrolmentTarget: null,
            version: Number(row.version),
          },
          request,
        });
        return ok({ id: row.id, version: Number(row.version), created: true });
      }
      const [current] = await run<{ id: string; revenue: string | null; enrolments: number | null; version: number }>(
        sp,
        sql`select id, revenue_target_vnd as revenue, enrolment_target as enrolments, version from sales_target
             where tenant_id = ${ctx.tenantId}::uuid and ${personWhere(branchId, monthDate, salesUserId)} for update`,
      );
      if (!current || Number(current.version) !== d.version) return fail("sales_target.stale");
      const previousRevenue = vndOrNull(current.revenue);
      if (previousRevenue === d.revenueTargetVnd && current.enrolments === d.enrolmentTarget) return ok({ id: current.id, version: Number(current.version), created: false });
      const [row] = await run<{ id: string; version: number }>(
        sp,
        sql`update sales_target
               set revenue_target_vnd = ${d.revenueTargetVnd}::bigint, enrolment_target = ${d.enrolmentTarget}::integer,
                   version = version + 1, updated_at = now()
             where tenant_id = ${ctx.tenantId}::uuid and id = ${current.id}::uuid and version = ${d.version}
             returning id, version`,
      );
      if (!row) return fail("sales_target.stale");
      await writeAudit(sp, {
        action: "sales_target.set",
        entityType: "sales_target",
        entityId: row.id,
        branchId,
        metadata: {
          month: monthDate,
          salesUserId,
          created: false,
          revenueTargetVnd: d.revenueTargetVnd,
          enrolmentTarget: d.enrolmentTarget,
          previousRevenueTargetVnd: previousRevenue,
          previousEnrolmentTarget: current.enrolments,
          version: Number(row.version),
        },
        request,
      });
      return ok({ id: row.id, version: Number(row.version), created: false });
    });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23505") return fail("sales_target.stale");
    if (c.code === "23514") return fail(c.constraint_name === "sales_target_user" ? "sales_target.person_not_eligible" : "validation.invalid");
    if (c.code === "23503") return fail("validation.invalid");
    if (c.code === "42501") throw refuse();
    throw e;
  }
}

/** Clears a target (deletes the row). Clearing the branch row returns the branch to the team total. */
export async function clearSalesTarget(deps: SalesTargetDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ cleared: boolean }>> {
  const { tx, request } = deps;
  const branchRaw = lower((raw as { branchId?: unknown } | null | undefined)?.branchId);
  await authorizeSalesTargetWrite(tx, ctx, branchRaw);
  const parsed = clearSchema.safeParse(raw);
  if (!parsed.success) return fail(specificCode(parsed.error) ?? "validation.invalid");
  const d = parsed.data;
  const branchId = d.branchId.toLowerCase();
  const salesUserId = d.salesUserId?.toLowerCase() ?? null;
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (!monthInWindow(d.month, monthOfDate(today))) return fail("sales_target.month_invalid");
  const monthDate = `${d.month}-01`;
  try {
    return await tx.transaction(async (sp): Promise<Result<{ cleared: boolean }>> => {
      const [row] = await run<{ id: string; revenue: string | null; enrolments: number | null }>(
        sp,
        sql`delete from sales_target
             where tenant_id = ${ctx.tenantId}::uuid and ${personWhere(branchId, monthDate, salesUserId)} and version = ${d.version}
             returning id, revenue_target_vnd as revenue, enrolment_target as enrolments`,
      );
      if (!row) return fail("sales_target.stale");
      await writeAudit(sp, {
        action: "sales_target.cleared",
        entityType: "sales_target",
        entityId: row.id,
        branchId,
        metadata: { month: monthDate, salesUserId, previousRevenueTargetVnd: vndOrNull(row.revenue), previousEnrolmentTarget: row.enrolments },
        request,
      });
      return ok({ cleared: true });
    });
  } catch (e) {
    if (pgError(e).code === "42501") throw new ForbiddenError({ ctx, action: "write", resource: "sales_targets", branchId, reason: "role", entity: { type: "branch", id: branchId } });
    throw e;
  }
}
