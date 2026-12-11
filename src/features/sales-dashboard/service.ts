// Sales dashboard (issue #164, slice D; architecture.md "Contract: sales dashboard"; defaults rows 34, 68,
// 140, 141, 186-190). Rules:
// - Who: sales get only their own figures (reason `own` for anyone else); branch managers and accountants
//   the people of their branches; the owner all. HR and teachers get 403 (ForbiddenError, audited by the
//   entry point) before anything is looked up.
// - Everything runs in the caller's transaction (row-level security as the caller); never the system actor.
// - Revenue and targets come from getCommissionSummary and listSalesTargets (rows 187-188). Enrolments:
//   an enrolment counts for a salesperson in the month of their first non-voided payment line on it, at
//   that line's branch (row 189), filtered by `sales.enrolment_target_counts`. New vs renewal is the
//   commission line's kind (row 140). Pipeline and conversion read `lead` (row 190).
// - Never put another person's revenue, enrolments, target, pipeline or conversion into a sales caller's
//   result: every query is narrowed to the caller and the leaderboard rows carry no amounts.
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import type { LeadSourceKey, LeadStage } from "@/db/schema";
import { enabledStages } from "@/features/leads/service";
import { monthDateBounds, monthOfDate, monthUtcBounds, parseMonth } from "@/features/commission/form";
import { getCommissionSummary } from "@/features/commission/service";
import { listSalesTargets } from "@/features/sales-targets/service";
import { tenantToday } from "@/lib/tenancy/today";
import { fail, ok, type Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import { salesDashboardScope } from "./access";
import { countedEnrolments, emptyKindFigures, mergeConversion, stageCounts } from "./compute";
import { dashboardSchema } from "./params";
import type { BranchDashboard, BranchTotal, DashboardKind, KindFigures, LeaderboardEntry, PersonFigures, SalesDashboard, SourceConversion } from "./types";

export type SalesDashboardDeps = { tx: Tx; now?: () => Date };

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

function vnd(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("sales dashboard figure is not a safe integer");
  return n;
}

const lower = (v: unknown): string | null => (typeof v === "string" ? v.toLowerCase() : null);

type EnrolRow = { branch_id: string; sales_user_id: string; enrolment_kind: DashboardKind; n: number };
type RevenueRow = { branch_id: string; sales_user_id: string; enrolment_kind: DashboardKind; revenue: string };
type PipelineRow = { branch_id: string; assigned_user_id: string | null; stage: LeadStage; n: number };
type ConversionRow = {
  branch_id: string;
  assigned_user_id: string | null;
  lead_source_id: string | null;
  system_key: LeadSourceKey | null;
  name: string | null;
  leads: number;
  enrolled: number;
  lost: number;
};
type BoardRow = { branch_id: string; sales_user_id: string; rank: number; revenue_vnd: string | null; is_me: boolean; full_name: string };

// ---------------------------------------------------------------------------------------------

/** The month's sales figures per branch: targets, enrolments, pipeline, conversion, new vs renewal and rank. */
export async function getSalesDashboard(
  deps: SalesDashboardDeps,
  ctx: PermissionContext,
  raw: { month?: string; branchId?: string; salesUserId?: string } | null | undefined,
): Promise<Result<SalesDashboard>> {
  const { tx } = deps;
  // The role first, so a refused role is a 403 whatever else is wrong with the input.
  const scope = salesDashboardScope(ctx, lower(raw?.branchId), lower(raw?.salesUserId));
  const parsed = dashboardSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  let month = monthOfDate(today);
  if (parsed.data.month !== undefined && parsed.data.month !== "") {
    const m = parseMonth(parsed.data.month);
    if (!m) return fail("sales_dashboard.month_invalid");
    month = m;
  }
  const branchFilter = parsed.data.branchId?.toLowerCase();
  // A manager's `salesUserId` is checked here; the screen narrows the table to that person (the result keeps
  // everyone, so the person picker and the branch panels stay complete).
  const focus = scope.ownUserId ? null : (parsed.data.salesUserId?.toLowerCase() ?? null);
  const own = scope.ownUserId;
  const branchIds = branchFilter ? [branchFilter] : scope.branchIds;

  if (focus) {
    const [known] = await run<{ ok: number }>(
      tx,
      sql`select 1 as ok from app_user u
           where u.tenant_id = ${ctx.tenantId}::uuid and u.id = ${focus}::uuid
             and (exists (select 1 from user_branch ub where ub.tenant_id = u.tenant_id and ub.user_id = u.id and ub.branch_id = any(${uuidArray(branchIds)}))
               or exists (select 1 from commission_line l where l.tenant_id = u.tenant_id and l.sales_user_id = u.id and l.branch_id = any(${uuidArray(branchIds)}))
               or exists (select 1 from lead d where d.tenant_id = u.tenant_id and d.assigned_user_id = u.id and d.branch_id = any(${uuidArray(branchIds)}))
               or exists (select 1 from sales_target st where st.tenant_id = u.tenant_id and st.sales_user_id = u.id and st.branch_id = any(${uuidArray(branchIds)})))
           limit 1`,
    );
    if (!known) return fail("sales_dashboard.sales_user_invalid");
  }

  const input = { month, ...(branchFilter ? { branchId: branchFilter } : {}) };
  // The summary is read once and handed to the targets list; the tenant's date is read once for both.
  const when = { today, timeZone };
  // The card revenue comes from here (sum of base_vnd); the trend sums base_vnd itself in trend-service.ts.
  // The two must change together.
  const summary = await getCommissionSummary({ tx, now: deps.now, today: when }, ctx, input);
  if (!summary.ok) return summary;
  const targets = await listSalesTargets({ tx, now: deps.now, today: when, summary: summary.data }, ctx, input);
  if (!targets.ok) return targets;
  const mode = await getTenantSetting(tx, "sales.enrolment_target_counts");
  const enabled = await enabledStages(tx);

  const { from, toExclusive } = monthDateBounds(month);
  const utc = monthUtcBounds(month, timeZone);
  const ids = uuidArray(branchIds);
  const tenant = sql`${ctx.tenantId}::uuid`;
  const ownLine = own ? sql`and l.sales_user_id = ${own}::uuid` : sql``;
  const ownLead = own ? sql`and l.assigned_user_id = ${own}::uuid` : sql``;

  // SQL A: enrolments counted in the month (first non-voided payment line per enrolment and salesperson).
  const enrolRows = await run<EnrolRow>(
    tx,
    sql`select l.branch_id, l.sales_user_id, l.enrolment_kind, count(*)::int as n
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
         group by 1, 2, 3`,
  );
  // SQL B: revenue by kind (all lines of the month; sums to the revenue figure).
  const revenueRows = await run<RevenueRow>(
    tx,
    sql`select l.branch_id, l.sales_user_id, l.enrolment_kind, sum(l.base_vnd)::bigint as revenue
          from commission_line l
         where l.tenant_id = ${tenant} and l.branch_id = any(${ids})
           and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date ${ownLine}
         group by 1, 2, 3`,
  );
  // SQL C: pipeline. Open stages now; enrolled and lost only when they changed in the month.
  const pipelineRows = await run<PipelineRow>(
    tx,
    sql`select l.branch_id, l.assigned_user_id, l.stage, count(*)::int as n
          from lead l
         where l.tenant_id = ${tenant} and l.branch_id = any(${ids}) ${ownLead}
           and (l.stage not in ('enrolled', 'lost') or (l.stage_changed_at >= ${utc.from}::timestamptz and l.stage_changed_at < ${utc.to}::timestamptz))
         group by 1, 2, 3`,
  );
  // SQL D: conversion by source for the leads created in the month.
  const conversionRows = await run<ConversionRow>(
    tx,
    sql`select l.branch_id, l.assigned_user_id, l.lead_source_id, s.system_key, s.name,
               count(*)::int as leads,
               (count(*) filter (where l.stage = 'enrolled'))::int as enrolled,
               (count(*) filter (where l.stage = 'lost'))::int as lost
          from lead l
          left join lead_source s on s.tenant_id = l.tenant_id and s.id = l.lead_source_id
         where l.tenant_id = ${tenant} and l.branch_id = any(${ids}) ${ownLead}
           and l.created_at >= ${utc.from}::timestamptz and l.created_at < ${utc.to}::timestamptz
         group by 1, 2, 3, 4, 5`,
  );
  // The ranks (sales get no amounts from the database function).
  const boardRows = await run<BoardRow>(
    tx,
    sql`select b.branch_id, b.sales_user_id, b.rank, b.revenue_vnd, b.is_me, u.full_name
          from app_sales_leaderboard(${`${month}-01`}::date, ${ids}) b
          join app_user u on u.tenant_id = ${tenant} and u.id = b.sales_user_id
         order by b.branch_id, b.rank, u.full_name, b.sales_user_id`,
  );

  // Names of people who only appear in leads or lines the summary and targets did not name.
  const names = new Map<string, string>();
  for (const b of targets.data.branches) for (const p of b.people) if (p.salesName) names.set(p.salesUserId, p.salesName);
  for (const r of summary.data.rows) names.set(r.salesUserId, r.salesName);
  const wanted = new Set<string>();
  for (const r of [...enrolRows, ...revenueRows]) wanted.add(r.sales_user_id);
  for (const r of [...pipelineRows, ...conversionRows]) if (r.assigned_user_id) wanted.add(r.assigned_user_id);
  const missing = [...wanted].filter((id) => !names.has(id));
  if (missing.length) {
    for (const r of await run<{ id: string; full_name: string }>(tx, sql`select id, full_name from app_user where tenant_id = ${tenant} and id = any(${uuidArray(missing)})`)) names.set(r.id, r.full_name);
  }

  const branches: BranchDashboard[] = [];
  for (const tb of targets.data.branches) {
    const bid = tb.branchId;
    const bEnrol = enrolRows.filter((r) => r.branch_id === bid);
    const bRev = revenueRows.filter((r) => r.branch_id === bid);
    const bPipe = pipelineRows.filter((r) => r.branch_id === bid);
    const bConv = conversionRows.filter((r) => r.branch_id === bid);
    const bSummary = summary.data.rows.filter((r) => r.branchId === bid);
    const bBoard = boardRows.filter((r) => r.branch_id === bid);
    const targetOf = new Map(tb.people.map((p) => [p.salesUserId, p]));

    const toConversion = (rows: ConversionRow[]): SourceConversion[] =>
      mergeConversion(rows.map((r) => ({ leadSourceId: r.lead_source_id, systemKey: r.system_key, name: r.name, leads: r.leads, enrolled: r.enrolled, lost: r.lost })));
    const kindFigures = (e: EnrolRow[], r: RevenueRow[]): KindFigures => {
      const k = emptyKindFigures();
      for (const x of e) k[x.enrolment_kind].enrolments += x.n;
      for (const x of r) k[x.enrolment_kind].revenueVnd += vnd(x.revenue);
      return k;
    };

    const personIds = new Set<string>();
    if (own) personIds.add(own);
    else {
      for (const p of tb.people) personIds.add(p.salesUserId);
      for (const r of bSummary) personIds.add(r.salesUserId);
      for (const r of [...bEnrol, ...bRev]) personIds.add(r.sales_user_id);
      for (const r of [...bPipe, ...bConv]) if (r.assigned_user_id) personIds.add(r.assigned_user_id);
    }
    const people: PersonFigures[] = [];
    for (const id of personIds) {
      const t = targetOf.get(id);
      const sumRow = bSummary.find((r) => r.salesUserId === id);
      const byKind = kindFigures(bEnrol.filter((r) => r.sales_user_id === id), bRev.filter((r) => r.sales_user_id === id));
      const pipeline = stageCounts(bPipe.filter((r) => r.assigned_user_id === id).map((r) => ({ stage: r.stage, n: r.n })), enabled);
      const conversion = toConversion(bConv.filter((r) => r.assigned_user_id === id));
      const board = bBoard.find((r) => r.sales_user_id === id);
      const person: PersonFigures = {
        salesUserId: id,
        salesName: names.get(id) ?? "",
        current: t?.current ?? false,
        revenueVnd: sumRow?.baseVnd ?? 0,
        revenueTargetVnd: t?.revenueTargetVnd ?? null,
        enrolments: countedEnrolments(byKind, mode),
        enrolmentTarget: t?.enrolmentTarget ?? null,
        byKind,
        pipeline,
        conversion,
        rank: board?.rank ?? null,
      };
      const hasData =
        sumRow !== undefined || t?.revenueTargetVnd != null || t?.enrolmentTarget != null || byKind.new.enrolments + byKind.renewal.enrolments > 0 || pipeline.some((s) => s.count > 0) || conversion.length > 0 || person.rank !== null;
      // Sales: only where they have something. Managers: everyone listed, except an owner shown only so a
      // target could be set (no target, no figures).
      if (!hasData && (own || t?.role === "owner")) continue;
      people.push(person);
    }
    people.sort((a, b) => a.salesName.localeCompare(b.salesName, "vi") || a.salesUserId.localeCompare(b.salesUserId));
    if (own && people.length === 0) continue;

    let total: BranchTotal | null = null;
    if (!own) {
      const byKind = kindFigures(bEnrol, bRev);
      total = {
        revenueVnd: bSummary.reduce((a, r) => a + r.baseVnd, 0),
        revenueTargetVnd: tb.branch?.effective.revenueTargetVnd ?? null,
        enrolments: countedEnrolments(byKind, mode),
        enrolmentTarget: tb.branch?.effective.enrolmentTarget ?? null,
        byKind,
        pipeline: stageCounts(bPipe.map((r) => ({ stage: r.stage, n: r.n })), enabled),
        conversion: toConversion(bConv),
        unassignedPipeline: stageCounts(bPipe.filter((r) => r.assigned_user_id === null).map((r) => ({ stage: r.stage, n: r.n })), enabled),
        unassignedConversion: toConversion(bConv.filter((r) => r.assigned_user_id === null)),
      };
    }
    const leaderboard: LeaderboardEntry[] = bBoard.map((r) => ({
      salesUserId: own && !r.is_me ? null : r.sales_user_id,
      salesName: r.full_name,
      rank: r.rank,
      isMe: r.is_me,
      revenueVnd: own || r.revenue_vnd === null ? null : vnd(r.revenue_vnd),
    }));
    branches.push({ branchId: bid, branchName: tb.branchName, total, people, leaderboard });
  }
  return ok({ month, enrolmentCounts: mode, pendingCount: summary.data.pendingCount, branches });
}
