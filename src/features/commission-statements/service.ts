// Monthly commission statements (issue #153, slice D; architecture.md "Migrated: commission statements";
// defaults rows 9, 34, 145, 166, 167, 177-180). Rules:
// - Who: the owner, branch managers and accountants read the statements of their branches, drafts
//   included; sales only their own approved ones (a draft, someone else's or a missing id is `not_found`,
//   never 403 with details). Build and discard: owner and accountant of the branch. Approval: the owner
//   only, and only once the month has ended in the center's time zone (row 179). HR and teachers get 403
//   (ForbiddenError, audited by the entry point) before anything is looked up.
// - The database does the work (do not re-implement it here): app_commission_build_statements builds
//   and rebuilds, the commission_statement guard stamps the approval, refuses a stale tier bonus and
//   locks an approved statement. Every read and write runs in the caller's own transaction.
// - The total is never stored: sum of the lines' amount_vnd + tier_bonus_vnd, computed in one query. It
//   may be negative (row 178).
import { sql, type SQL } from "drizzle-orm";
import { tenant, type Tx } from "@/db";
import type { CommissionLineItem } from "@/features/commission/service";
import { tenantToday } from "@/features/students/service";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import {
  approvalsSchema,
  buildSchema,
  exportFileName,
  exportMonthSchema,
  exportOneSchema,
  listSchema,
  MAX_EXPORT_LINES,
  monthDateBounds,
  monthHasEnded,
  monthOfDate,
  monthOfPeriod,
  parseMonth,
  previousMonth,
  statementSchema,
  statementTotal,
  versionedSchema,
  type ExportFormat,
  type StatementStatus,
} from "./form";
import { authorizeStatementRole, buildableBranchIds, maySeeStatement, salesMaySeeRules, statementReadScope } from "./access";
import { monthWorkbook, PDF_TYPE, statementWorkbook, XLSX_TYPE, type StatementExportLabels, type StatementFile } from "./export";
import { renderStatementPdf } from "./pdf";

export type CommissionStatementDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };
export type CommissionStatementStatus = StatementStatus;

export type CommissionStatementSummary = {
  id: string;
  version: number;
  status: CommissionStatementStatus;
  /** `YYYY-MM`. */
  month: string;
  branchId: string;
  branchName: string;
  salesUserId: string;
  salesName: string;
  lineCount: number;
  /** Sum of base_vnd (may be negative). */
  revenueVnd: number;
  /** Sum of amount_vnd (may be negative). */
  linesTotalVnd: number;
  tierBonusVnd: number;
  totalVnd: number;
  /** ISO, UTC: the last build or change. */
  builtAt: string;
  approvedAt: string | null;
  approvedByName: string | null;
};

export type CommissionStatementLine = CommissionLineItem & {
  /** Earned before the statement's month: a late line carried over (row 178). */
  carriedOver: boolean;
};

export type CommissionStatementDetail = CommissionStatementSummary & {
  /** earned_on asc, created_at asc. */
  lines: CommissionStatementLine[];
  /** A tier was reached. Its rule (id, threshold, rate) only when the reader may see the rules; null fields for sales when `commission.sales_see_rules` is off. */
  tier: null | { ruleId: string | null; thresholdVnd: number | null; percentBp: number | null; amountVnd: number | null };
  /** Drafts only, for owner, accountant and branch manager: unfiled lines of this salesperson and branch earned up to the month's end. */
  unfiledSinceBuild: number;
  canRebuild: boolean;
  canDiscard: boolean;
  canApprove: boolean;
  /** The statement's month has ended in the center's time zone (approval is allowed from then). */
  monthEnded: boolean;
};

export type BuiltStatement = {
  statementId: string;
  salesUserId: string;
  created: boolean;
  addedLineCount: number;
  lineCount: number;
  revenueVnd: number;
  linesTotalVnd: number;
  tierRuleId: string | null;
  tierBonusVnd: number;
  totalVnd: number;
  version: number;
};

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

type PgError = { code?: string; constraint_name?: string; detail?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/** A bigint column (a string from the driver) as an integer VND; refuses anything beyond a safe integer. */
function vnd(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("commission amount is not a safe integer");
  return n;
}
const vndOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : vnd(value));
const run = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[];

const forbid = (ctx: PermissionContext, action: "read" | "write", resource: "commission_statements" | "commission_statement_approval", branchId: string | null) =>
  new ForbiddenError({ ctx, action, resource, branchId, reason: "role" });

type SummaryRow = {
  id: string;
  version: number;
  status: CommissionStatementStatus;
  period_month: string;
  branch_id: string;
  branch_name: string;
  sales_user_id: string;
  sales_name: string;
  tier_bonus_vnd: string;
  tier_rule_id: string | null;
  updated_at: Date | string;
  approved_at: Date | string | null;
  approved_by_name: string | null;
  line_count: string;
  revenue: string;
  lines_total: string;
};

/** Statements with their line counts and sums, in one query; `where` filters (the database hides the rest). */
async function selectSummaries(tx: Tx, ctx: PermissionContext, where: SQL, order: SQL = sql`b.name, u.full_name, st.period_month, st.id`): Promise<(CommissionStatementSummary & { tierRuleId: string | null })[]> {
  const rows = await run<SummaryRow>(
    tx,
    sql`select st.id, st.version, st.status, st.period_month::text as period_month, st.branch_id, b.name as branch_name,
               st.sales_user_id, u.full_name as sales_name, st.tier_bonus_vnd, st.tier_rule_id, st.updated_at, st.approved_at,
               ap.full_name as approved_by_name, count(l.id) as line_count,
               coalesce(sum(l.base_vnd), 0)::bigint as revenue, coalesce(sum(l.amount_vnd), 0)::bigint as lines_total
          from commission_statement st
          join branch b on b.tenant_id = st.tenant_id and b.id = st.branch_id
          join app_user u on u.tenant_id = st.tenant_id and u.id = st.sales_user_id
          left join app_user ap on ap.tenant_id = st.tenant_id and ap.id = st.approved_by
          left join commission_line l on l.tenant_id = st.tenant_id and l.statement_id = st.id
         where st.tenant_id = ${ctx.tenantId}::uuid and ${where}
         group by st.id, b.name, u.full_name, ap.full_name
         order by ${order}`,
  );
  return rows.map((r) => {
    const linesTotalVnd = vnd(r.lines_total);
    const tierBonusVnd = vnd(r.tier_bonus_vnd);
    return {
      id: r.id,
      version: Number(r.version),
      status: r.status,
      month: monthOfPeriod(r.period_month),
      branchId: r.branch_id,
      branchName: r.branch_name,
      salesUserId: r.sales_user_id,
      salesName: r.sales_name,
      lineCount: vnd(r.line_count),
      revenueVnd: vnd(r.revenue),
      linesTotalVnd,
      tierBonusVnd,
      totalVnd: statementTotal(linesTotalVnd, tierBonusVnd),
      builtAt: new Date(r.updated_at).toISOString(),
      approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
      approvedByName: r.approved_by_name,
      tierRuleId: r.tier_rule_id,
    };
  });
}

const stripTier = (s: CommissionStatementSummary & { tierRuleId?: string | null }): CommissionStatementSummary => {
  const summary: CommissionStatementSummary & { tierRuleId?: string | null } = { ...s };
  delete summary.tierRuleId;
  return summary;
};

type LineRow = {
  id: string;
  statement_id: string;
  earned_on: string;
  kind: CommissionLineItem["kind"];
  branch_id: string;
  enrolment_id: string;
  student_name: string | null;
  moved_away: boolean;
  course_name: string;
  receipt_number: string | null;
  base_vnd: string;
  amount_vnd: string;
  enrolment_kind: CommissionLineItem["enrolmentKind"];
  percent_bp: number | null;
  fixed_vnd: string | null;
  carried_over: boolean;
};

/** The lines of the given statements, grouped by statement, earned_on asc then created_at asc. */
async function loadLines(tx: Tx, ctx: PermissionContext, statementIds: string[], showRules: boolean): Promise<Map<string, CommissionStatementLine[]>> {
  const out = new Map<string, CommissionStatementLine[]>(statementIds.map((id) => [id, []]));
  if (statementIds.length === 0) return out;
  const rows = await run<LineRow>(
    tx,
    sql`select l.id, l.statement_id, l.earned_on::text as earned_on, l.kind, l.branch_id, l.enrolment_id,
               coalesce(s.full_name, f.full_name) as student_name, (s.id is null) as moved_away, c.name as course_name,
               rc.receipt_number, l.base_vnd, l.amount_vnd, l.enrolment_kind, l.percent_bp, l.fixed_vnd,
               (l.earned_on < st.period_month) as carried_over
          from commission_line l
          join commission_statement st on st.tenant_id = l.tenant_id and st.id = l.statement_id
          join enrolment e on e.tenant_id = l.tenant_id and e.id = l.enrolment_id
          join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
          left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
          left join student_former_branch f on f.tenant_id = l.tenant_id and f.branch_id = l.branch_id and f.student_id = e.student_id
          left join receipt rc on rc.tenant_id = l.tenant_id and rc.payment_id = l.payment_id
          left join commission_accrual_job j on j.tenant_id = l.tenant_id and j.id = l.accrual_job_id
         where l.tenant_id = ${ctx.tenantId}::uuid and l.statement_id = any(${uuidArray(statementIds)})
         order by l.earned_on asc, l.created_at asc, j.seq asc nulls last, l.id`,
  );
  for (const r of rows) {
    out.get(r.statement_id)!.push({
      id: r.id,
      earnedOn: r.earned_on,
      kind: r.kind,
      branchId: r.branch_id,
      enrolmentId: r.enrolment_id,
      studentName: r.student_name ?? "",
      studentMovedAway: r.moved_away && !r.student_name,
      courseName: r.course_name,
      receiptNumber: r.receipt_number,
      baseVnd: vnd(r.base_vnd),
      amountVnd: vnd(r.amount_vnd),
      enrolmentKind: r.enrolment_kind,
      percentBp: showRules ? r.percent_bp : null,
      fixedVnd: showRules ? vndOrNull(r.fixed_vnd) : null,
      carriedOver: r.carried_over,
    });
  }
  return out;
}

/** The statement visible to the caller, or null (missing, other tenant, other branch, a sales draft or another salesperson's). */
async function findStatement(tx: Tx, ctx: PermissionContext, statementId: string) {
  const [s] = await selectSummaries(tx, ctx, sql`st.id = ${statementId}::uuid`);
  return s && maySeeStatement(ctx, s) ? s : null;
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/**
 * A month's statements with totals. Default month: the center's previous month (a statement is built after
 * the month ends). Sales: their own approved ones only.
 */
export async function listCommissionStatements(
  deps: CommissionStatementDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ month: string; statements: CommissionStatementSummary[]; buildableBranchIds: string[] }>> {
  const { tx } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  const scope = statementReadScope(ctx, typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  const parsed = listSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { today } = await tenantToday(deps, ctx.tenantId);
  const month = parsed.data.month === undefined || parsed.data.month === "" ? previousMonth(today) : parseMonth(parsed.data.month);
  if (!month) return fail("commission.month_invalid");
  const branchIds = parsed.data.branchId ? [parsed.data.branchId.toLowerCase()] : scope.branchIds;
  const status: StatementStatus | undefined = scope.ownUserId ? "approved" : parsed.data.status;
  const rows = await selectSummaries(
    tx,
    ctx,
    sql`st.branch_id = any(${uuidArray(branchIds)}) and st.period_month = ${monthDateBounds(month).from}::date
        ${scope.ownUserId ? sql`and st.sales_user_id = ${scope.ownUserId}::uuid` : sql``}
        ${status ? sql`and st.status = ${status}` : sql``}`,
  );
  return ok({ month, statements: rows.map(stripTier), buildableBranchIds: buildableBranchIds(ctx) });
}

export async function getCommissionStatement(deps: CommissionStatementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<CommissionStatementDetail>> {
  const { tx } = deps;
  const scope = authorizeStatementRole(ctx);
  const parsed = statementSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("commission_statement.not_found");
  const found = await findStatement(tx, ctx, parsed.data.statementId.toLowerCase());
  if (!found) return fail("commission_statement.not_found");
  const tierRuleId = found.tierRuleId;
  const summary = stripTier(found);
  const showRules = ctx.role !== "sales" || (await salesMaySeeRules(tx));
  const lines = (await loadLines(tx, ctx, [summary.id], showRules)).get(summary.id)!;

  let tier: CommissionStatementDetail["tier"] = null;
  if (tierRuleId) {
    tier = { ruleId: showRules ? tierRuleId : null, thresholdVnd: null, percentBp: null, amountVnd: null };
    if (showRules) {
      const [rule] = await run<{ threshold_vnd: string | null; percent_bp: number | null; amount_vnd: string | null }>(
        tx,
        sql`select threshold_vnd, percent_bp, amount_vnd from commission_rule where tenant_id = ${ctx.tenantId}::uuid and id = ${tierRuleId}::uuid`,
      );
      if (rule) tier = { ruleId: tierRuleId, thresholdVnd: vndOrNull(rule.threshold_vnd), percentBp: rule.percent_bp, amountVnd: vndOrNull(rule.amount_vnd) };
    }
  }

  const { today } = await tenantToday(deps, ctx.tenantId);
  const draft = summary.status === "draft";
  let unfiledSinceBuild = 0;
  if (draft && !scope.ownUserId) {
    const [row] = await run<{ n: string }>(
      tx,
      sql`select count(*) as n from commission_line
           where tenant_id = ${ctx.tenantId}::uuid and statement_id is null and branch_id = ${summary.branchId}::uuid
             and sales_user_id = ${summary.salesUserId}::uuid and earned_on < ${monthDateBounds(summary.month).toExclusive}::date`,
    );
    unfiledSinceBuild = vnd(row?.n ?? 0);
  }
  const mayWrite = draft && buildableBranchIds(ctx).includes(summary.branchId);
  const monthEnded = monthHasEnded(summary.month, today);
  return ok({
    ...summary,
    lines,
    tier,
    unfiledSinceBuild,
    canRebuild: mayWrite,
    canDiscard: mayWrite,
    canApprove: draft && ctx.role === "owner" && monthEnded,
    monthEnded,
  });
}

/** Drafts of months that have ended, oldest month first: what the owner still has to approve. */
export async function listStatementApprovals(deps: CommissionStatementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ statements: CommissionStatementSummary[] }>> {
  const { tx } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  authorize(ctx, "read", "commission_statement_approval", typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  const parsed = approvalsSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const { today } = await tenantToday(deps, ctx.tenantId);
  const currentMonthStart = `${monthOfDate(today)}-01`;
  const rows = await selectSummaries(
    tx,
    ctx,
    sql`st.status = 'draft' and st.period_month < ${currentMonthStart}::date
        ${parsed.data.branchId ? sql`and st.branch_id = ${parsed.data.branchId.toLowerCase()}::uuid` : sql``}`,
    sql`st.period_month asc, b.name, u.full_name, st.id`,
  );
  return ok({ statements: rows.map(stripTier) });
}

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

type BuildRow = {
  statement_id: string;
  sales_user_id: string;
  created: boolean;
  added_line_count: number;
  line_count: number;
  revenue_vnd: string;
  lines_total_vnd: string;
  tier_rule_id: string | null;
  tier_bonus_vnd: string;
  total_vnd: string;
  version: number;
};

/** Builds (or rebuilds) the month's drafts of a branch (owner and accountant of the branch). One `.built` entry per statement. */
export async function buildCommissionStatements(
  deps: CommissionStatementDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ month: string; branchId: string; statements: BuiltStatement[] }>> {
  const { tx, request } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  authorize(ctx, "write", "commission_statements", typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  const parsed = buildSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const month = parseMonth(parsed.data.month);
  if (!month) return fail("commission.month_invalid");
  const branchId = parsed.data.branchId.toLowerCase();
  const periodMonth = monthDateBounds(month).from;
  try {
    const statements = await tx.transaction(async (sp) => {
      const rows = await run<BuildRow>(sp, sql`select * from app_commission_build_statements(${branchId}::uuid, ${periodMonth}::date)`);
      const built: BuiltStatement[] = rows.map((r) => ({
        statementId: r.statement_id,
        salesUserId: r.sales_user_id,
        created: r.created,
        addedLineCount: Number(r.added_line_count),
        lineCount: Number(r.line_count),
        revenueVnd: vnd(r.revenue_vnd),
        linesTotalVnd: vnd(r.lines_total_vnd),
        tierRuleId: r.tier_rule_id,
        tierBonusVnd: vnd(r.tier_bonus_vnd),
        totalVnd: vnd(r.total_vnd),
        version: Number(r.version),
      }));
      for (const b of built) {
        await writeAudit(sp, {
          action: "commission_statement.built",
          entityType: "commission_statement",
          entityId: b.statementId,
          branchId,
          metadata: {
            periodMonth,
            salesUserId: b.salesUserId,
            created: b.created,
            addedLineCount: b.addedLineCount,
            lineCount: b.lineCount,
            revenueVnd: b.revenueVnd,
            linesTotalVnd: b.linesTotalVnd,
            tierRuleId: b.tierRuleId,
            tierBonusVnd: b.tierBonusVnd,
            totalVnd: b.totalVnd,
            version: b.version,
          },
          request,
        });
      }
      return built;
    });
    return ok({ month, branchId, statements });
  } catch (err) {
    const c = pgError(err);
    if (c.code === "42501") throw forbid(ctx, "write", "commission_statements", branchId);
    if (c.code === "22023" && c.constraint_name === "commission_statement_month_future") return fail("commission_statement.month_future");
    if (c.code === "55000" && c.constraint_name === "commission_statement_earlier_draft") return fail("commission_statement.earlier_draft");
    if (c.code === "55000" && c.constraint_name === "commission_statement_earlier_month_unbuilt") {
      // DETAIL: the earliest month (YYYY-MM-01) with commission on no statement; build and approve it first.
      const m = /^(\d{4})-(\d{2})-01$/.exec(c.detail ?? "");
      return fail("commission_statement.earlier_month_unbuilt", m ? { meta: { month: m[2], year: m[1] } } : {});
    }
    if (c.code === "23514" && /locked/.test(c.constraint_name ?? "")) return fail("commission_statement.locked");
    throw err;
  }
}

type LockedRow = { id: string; version: number; status: CommissionStatementStatus; branch_id: string };

/** Deletes a draft; its lines become unfiled again. Owner and accountant of the statement's branch. */
export async function discardCommissionStatement(deps: CommissionStatementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ releasedLineCount: number }>> {
  const { tx, request } = deps;
  authorize(ctx, "write", "commission_statements", null);
  const parsed = versionedSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.statementId.toLowerCase();
  try {
    return await tx.transaction(async (sp) => {
      const [locked] = await run<LockedRow>(
        sp,
        sql`select id, version, status, branch_id from commission_statement where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`,
      );
      // Reached through the id: a branch the caller does not hold is as good as missing.
      if (!locked || !buildableBranchIds(ctx).includes(locked.branch_id)) return fail("commission_statement.not_found");
      if (locked.status === "approved") return fail("commission_statement.locked");
      if (Number(locked.version) !== parsed.data.version) return fail("commission_statement.stale");
      const [s] = await selectSummaries(sp, ctx, sql`st.id = ${id}::uuid`);
      const deleted = await run<{ id: string }>(
        sp,
        sql`delete from commission_statement where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and version = ${parsed.data.version} and status = 'draft' returning id`,
      );
      if (deleted.length === 0) return fail("commission_statement.stale");
      await writeAudit(sp, {
        action: "commission_statement.discarded",
        entityType: "commission_statement",
        entityId: id,
        branchId: s.branchId,
        metadata: { periodMonth: monthDateBounds(s.month).from, salesUserId: s.salesUserId, lineCount: s.lineCount, totalVnd: s.totalVnd },
        request,
      });
      return ok({ releasedLineCount: s.lineCount });
    });
  } catch (err) {
    const c = pgError(err);
    if (c.code === "42501") throw forbid(ctx, "write", "commission_statements", null);
    if (c.code === "23514" && /locked/.test(c.constraint_name ?? "")) return fail("commission_statement.locked");
    throw err;
  }
}

/** Approves a draft (owner only, after the month has ended). The statement is locked from then on. */
export async function approveCommissionStatement(deps: CommissionStatementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<CommissionStatementSummary>> {
  const { tx, request } = deps;
  authorize(ctx, "write", "commission_statement_approval", null);
  const parsed = versionedSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.statementId.toLowerCase();
  const before = await findStatement(tx, ctx, id);
  if (!before) return fail("commission_statement.not_found");
  if (before.status === "approved") return fail("commission_statement.locked");
  if (before.version !== parsed.data.version) return fail("commission_statement.stale");
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (!monthHasEnded(before.month, today)) return fail("commission_statement.month_open");
  try {
    return await tx.transaction(async (sp) => {
      const updated = await run<{ id: string }>(
        sp,
        sql`update commission_statement set status = 'approved', version = version + 1
             where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and version = ${parsed.data.version} and status = 'draft' returning id`,
      );
      if (updated.length === 0) {
        const now = await findStatement(sp, ctx, id);
        return fail(now?.status === "approved" ? "commission_statement.locked" : "commission_statement.stale");
      }
      const after = (await findStatement(sp, ctx, id))!;
      await writeAudit(sp, {
        action: "commission_statement.approved",
        entityType: "commission_statement",
        entityId: id,
        branchId: after.branchId,
        metadata: {
          periodMonth: monthDateBounds(after.month).from,
          salesUserId: after.salesUserId,
          lineCount: after.lineCount,
          revenueVnd: after.revenueVnd,
          linesTotalVnd: after.linesTotalVnd,
          tierRuleId: after.tierRuleId,
          tierBonusVnd: after.tierBonusVnd,
          totalVnd: after.totalVnd,
          version: parsed.data.version,
        },
        request,
      });
      return ok(stripTier(after));
    });
  } catch (err) {
    const c = pgError(err);
    if (c.code === "42501") throw forbid(ctx, "write", "commission_statement_approval", before.branchId);
    if (c.code === "23514" && c.constraint_name === "commission_statement_tier_stale") return fail("commission_statement.tier_stale");
    if (c.code === "23514" && /locked/.test(c.constraint_name ?? "")) return fail("commission_statement.locked");
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------------------------

async function centerOf(tx: Tx, ctx: PermissionContext) {
  const [row] = await tx.select({ name: tenant.name, logoUrl: tenant.logoUrl, timeZone: tenant.timeZone }).from(tenant).where(sql`${tenant.id} = ${ctx.tenantId}::uuid`);
  return { name: row?.name ?? "", logoUrl: row?.logoUrl ?? null, timeZone: row?.timeZone ?? "Asia/Ho_Chi_Minh" };
}

/** One statement as Excel or PDF. The `.exported` entry is written before the bytes are returned. */
export async function exportCommissionStatement(
  deps: CommissionStatementDeps,
  ctx: PermissionContext,
  raw: unknown,
  labels: StatementExportLabels,
): Promise<Result<StatementFile>> {
  const { tx, request } = deps;
  authorizeStatementRole(ctx);
  const parsed = exportOneSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("commission_statement.not_found");
  const format = parsed.data.format;
  const detail = await getCommissionStatement(deps, ctx, { statementId: parsed.data.statementId });
  if (!detail.ok) return detail;
  if (format !== "xlsx" && format !== "pdf") return fail("commission_statement.format_invalid");
  const s = detail.data;
  await writeAudit(tx, {
    action: "commission_statement.exported",
    entityType: "commission_statement",
    entityId: s.id,
    branchId: s.branchId,
    metadata: { format, scope: "statement", periodMonth: monthDateBounds(s.month).from, statementCount: 1, salesUserId: s.salesUserId, includesDraft: s.status === "draft" },
    request,
  });
  const center = await centerOf(tx, ctx);
  const ext: ExportFormat = format;
  const bytes = ext === "xlsx" ? statementWorkbook(s, center, labels) : await renderStatementPdf(s, center, labels);
  return ok({ filename: exportFileName(s.month, s.id, ext), contentType: ext === "xlsx" ? XLSX_TYPE : PDF_TYPE, bytes });
}

/** A month of one branch as Excel (not for sales). */
export async function exportCommissionMonth(deps: CommissionStatementDeps, ctx: PermissionContext, raw: unknown, labels: StatementExportLabels): Promise<Result<StatementFile>> {
  const { tx, request } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  const branchArg = typeof branchRaw === "string" ? branchRaw.toLowerCase() : null;
  const scope = statementReadScope(ctx, branchArg);
  // The month export is for the people who see the whole team (sales: 403).
  if (scope.ownUserId) throw new ForbiddenError({ ctx, action: "read", resource: "commission_statements", branchId: branchArg, reason: "own" });
  const parsed = exportMonthSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const month = parseMonth(parsed.data.month);
  if (!month) return fail("commission.month_invalid");
  const branchId = parsed.data.branchId.toLowerCase();
  const periodMonth = monthDateBounds(month).from;
  const summaries = await selectSummaries(tx, ctx, sql`st.branch_id = ${branchId}::uuid and st.period_month = ${periodMonth}::date`);
  const lineTotal = summaries.reduce((n, s) => n + s.lineCount, 0);
  if (lineTotal > MAX_EXPORT_LINES) return fail("commission_statement.export_too_large");
  const lines = await loadLines(tx, ctx, summaries.map((s) => s.id), true);
  await writeAudit(tx, {
    action: "commission_statement.exported",
    entityType: "branch",
    entityId: branchId,
    branchId,
    metadata: { format: "xlsx", scope: "month", periodMonth, statementCount: summaries.length, salesUserId: null, includesDraft: summaries.some((s) => s.status === "draft") },
    request,
  });
  const bytes = monthWorkbook(summaries.map((s) => ({ summary: stripTier(s), lines: lines.get(s.id)! })), labels);
  return ok({ filename: exportFileName(month, branchId, "xlsx"), contentType: XLSX_TYPE, bytes });
}
