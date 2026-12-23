// Payroll periods and monthly pay statements (issue #142, slice C; architecture.md "Migrated: pay statement
// build"; defaults rows 8, 13, 33, 40 and 226). Rules:
// - Who (AC6): the owner, accountants and HR (of at least one branch) open and calculate periods; a branch manager
//   reads their branches' parts; teachers and sales are refused (403, audited by the entry point) before anything is
//   looked up. The database checks the same again (restricted_pay_* policies, app_pay_build_statements).
// - AC1/AC4: calculatePayrollPeriod runs app_pay_build_statements: one draft statement per teacher and branch with
//   one line per taught session (substitutes included, cancelled and untaught sessions never), priced by the rate
//   the pay-rate pick chooses; a session with no rate is an unpriced line, flagged on every screen (AC2).
// - AC3: recalculation rebuilds the drafts' session lines (adjustments stay, row 226); approved statements are
//   never touched. This service never changes a period in the build's transaction (0087 lock rule).
// - AC5: totals are sums of the lines' `amount_vnd`, rounded per line by the shared function (row 33); nothing
//   stored, so the teacher's total is the sum of the parts.
// - Audit: payroll_period.created / .deleted / .status_changed and, per statement a build touched,
//   pay_statement.built / .rebuilt / .discarded, with the metadata allowlisted in src/lib/audit/metadata.ts.
import { and, eq, sql } from "drizzle-orm";
import { branch, payrollPeriod, teacher, type PayrollPeriodStatus, type PayStatementBuildOutcome, type PayStatementLineKind, type PayStatementStatus, type PayRateUnit, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { authorizePayroll } from "./access";
import { monthRange, parsePayrollMonth } from "./list-params";
import { calculatePeriodSchema, createPeriodSchema, deletePeriodSchema, getStatementSchema, listStatementsSchema, proposePeriod, setPeriodStatusSchema } from "./form";

export type PayrollDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type PgError = { code?: string; constraint_name?: string; constraint?: string; detail?: string };
export const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

export function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = i.path.map(String).join(".");
    if (key && !fields[key] && /^(payroll\.[a-z_]+|pay_statement\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  const dates = fields.endsOn === "payroll.period_dates_invalid";
  return dates ? fail("payroll.period_dates_invalid", { fields }) : fail("validation.invalid", { fields });
}

/** The database's refusals as answers. A row-security or role refusal (42501) is a ForbiddenError. */
export function mapPayrollError(err: unknown, refuse: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  const name = c.constraint_name ?? c.constraint;
  if (c.code === "23P01" || (c.code === "23505" && name === "payroll_period_tenant_starts_key")) return fail("payroll.period_overlap");
  if (c.code === "23514") {
    if (name === "payroll_period_dates_check") return fail("payroll.period_dates_invalid");
    if (name === "payroll_period_locked") return fail("payroll.period_locked");
    // Review and approval (#143).
    if (name === "pay_statement_locked" || name === "pay_statement_line_locked") return fail("pay_statement.locked");
    if (name === "pay_statement_line_shape_check" || name === "pay_statement_line_note_check") return fail("pay_statement.adjustment_invalid");
    if (name === "pay_statement_line_correction") return fail("pay_statement.correction_invalid");
    if (name === "pay_statement_unpriced") return fail("pay_statement.unpriced");
    if (name === "pay_statement_rate_stale" || name === "pay_statement_session_stale") return fail("pay_statement.needs_recalculation");
    return fail("validation.invalid");
  }
  if (c.code === "55000" && name === "payroll_period_not_in_review") return fail("payroll.period_not_in_review");
  if (c.code === "55000" && name === "payroll_period_draft_statements") return fail("payroll.period_has_drafts");
  if (c.code === "42501" && name === "payroll_period_approve_scope") return fail("payroll.period_approve_scope");
  if (c.code === "40001" && name === "pay_statement_version_stale") return fail("conflict.stale");
  if (c.code === "P0002" && name === "pay_statement_not_found") return fail("pay_statement.not_found");
  if (c.code === "P0002" && name === "pay_statement_build_period_not_found") return fail("payroll.period_not_found");
  if (c.code === "55000" && name === "pay_statement_period_locked") return fail("payroll.period_locked");
  if (c.code === "23503" && name === "pay_statement_period_fk") return fail("payroll.period_in_use");
  if (c.code === "22023" || c.code === "22004") return fail("validation.invalid");
  if (c.code === "42501") throw refuse();
  return null;
}

export const refuser = (ctx: PermissionContext, action: "read" | "write", branchId: string | null) => () =>
  new ForbiddenError({ ctx, action, resource: "teacher_pay", branchId, reason: "role" });

// ---------------------------------------------------------------------------------------------
// Shared lookups
// ---------------------------------------------------------------------------------------------

export type PeriodRow = { id: string; startsOn: string; endsOn: string; status: PayrollPeriodStatus; version: number };

export async function loadPeriod(tx: Tx, periodId: string, lock = false): Promise<PeriodRow | null> {
  const q = tx
    .select({ id: payrollPeriod.id, startsOn: payrollPeriod.startsOn, endsOn: payrollPeriod.endsOn, status: payrollPeriod.status, version: payrollPeriod.version })
    .from(payrollPeriod)
    .where(eq(payrollPeriod.id, periodId));
  const [row] = await (lock ? q.for("update") : q);
  return row ?? null;
}

export const inUuids = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

export async function activeBranchCount(tx: Tx): Promise<number> {
  const [row] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from branch where status = 'active'`);
  return row?.n ?? 0;
}

// ---------------------------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------------------------

export type PayrollPeriodItem = {
  id: string;
  startsOn: string;
  endsOn: string;
  status: PayrollPeriodStatus;
  version: number;
  /** Statement parts the caller reads (one per teacher and branch). */
  draftCount: number;
  approvedCount: number;
  /** Session lines with no rate in those parts: the statements cannot be approved until priced (AC2). */
  unpricedLineCount: number;
  /** Open and without any statement (of any branch): the only period that can be deleted. */
  canDelete: boolean;
};

export type PayrollPeriodsScreen = {
  periods: PayrollPeriodItem[];
  /** What the "Mở kỳ lương" form proposes (row 13): the next calendar month after the latest period. */
  proposed: { startsOn: string; endsOn: string };
  today: string;
  timeZone: string;
  canEdit: boolean;
};

type PeriodAggRow = { id: string; starts_on: string; ends_on: string; status: PayrollPeriodStatus; version: number; drafts: number; approved: number; unpriced: number; any_statement: boolean };

/** Periods newest first with the caller's readable statement counts: one grouped query. Not audited. */
export async function listPayrollPeriods(deps: PayrollDeps, ctx: PermissionContext, filter: { month?: string | null } = {}): Promise<Result<PayrollPeriodsScreen>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const readable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  const canEdit = allowedBranchIdsFor(ctx, "write", "teacher_pay").length > 0;
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  // Issue #331: `month` (already validated YYYY-MM by parsePayrollMonth, re-checked here) keeps the periods that start in it.
  if (filter.month && !parsePayrollMonth(filter.month)) throw new Error("payroll list: month must be YYYY-MM");
  const range = filter.month ? monthRange(filter.month) : null;
  const monthWhere = range ? sql`where p.starts_on >= ${range.from}::date and p.starts_on < ${range.to}::date` : sql``;
  const rows = await tx.execute<PeriodAggRow>(sql`
    select p.id, p.starts_on::text as starts_on, p.ends_on::text as ends_on, p.status, p.version,
           count(distinct s.id) filter (where s.status = 'draft' and s.branch_id in (${inUuids(readable)}))::int as drafts,
           count(distinct s.id) filter (where s.status = 'approved' and s.branch_id in (${inUuids(readable)}))::int as approved,
           count(l.id) filter (where s.branch_id in (${inUuids(readable)}) and l.kind = 'session' and l.amount_vnd is null)::int as unpriced,
           exists (select 1 from pay_statement x where x.tenant_id = p.tenant_id and x.period_id = p.id) as any_statement
    from payroll_period p
    left join pay_statement s on s.tenant_id = p.tenant_id and s.period_id = p.id
    left join pay_statement_line l on l.tenant_id = s.tenant_id and l.statement_id = s.id
    ${monthWhere}
    group by p.id
    order by p.starts_on desc`);
  const periods: PayrollPeriodItem[] = rows.map((r) => ({
    id: r.id,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    status: r.status,
    version: r.version,
    draftCount: r.drafts,
    approvedCount: r.approved,
    unpricedLineCount: r.unpriced,
    canDelete: canEdit && r.status === "open" && r.any_statement !== true,
  }));
  // The proposed next period follows the latest period of all, not of the filtered list.
  const latestEnd = range ? ((await tx.execute<{ latest: string | null }>(sql`select max(ends_on)::text as latest from payroll_period`))[0]?.latest ?? null) : periods.reduce<string | null>((m, p) => (m === null || p.endsOn > m ? p.endsOn : m), null);
  return ok({ periods, proposed: proposePeriod(latestEnd, today), today, timeZone, canEdit });
}

/** Opens a period (defaults row 13: the form proposes the next calendar month). Periods never overlap. */
export async function createPayrollPeriod(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ periodId: string; version: number }>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = createPeriodSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { startsOn, endsOn } = parsed.data;
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp.insert(payrollPeriod).values({ tenantId: ctx.tenantId, startsOn, endsOn }).returning({ id: payrollPeriod.id, version: payrollPeriod.version });
      await writeAudit(sp, { action: "payroll_period.created", entityType: "payroll_period", entityId: row.id, metadata: { startsOn, endsOn }, request: deps.request });
      return ok({ periodId: row.id, version: row.version });
    });
  } catch (err) {
    const mapped = mapPayrollError(err, refuser(ctx, "write", null));
    if (mapped) return mapped;
    throw err;
  }
}

/**
 * open <-> in_review, and in_review -> approved (#143 AC2: "Duyệt kỳ lương": every statement of the period approved, the
 * approver holding every active branch; both checked again by payroll_period_guard). The period is locked FOR UPDATE
 * first (0087 lock rule); optimistic `version`.
 */
export async function setPayrollPeriodStatus(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ periodId: string; version: number; status: PayrollPeriodStatus }>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = setPeriodStatusSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const periodId = input.periodId.toLowerCase();
  try {
    return await tx.transaction(async (sp) => {
      const p = await loadPeriod(sp, periodId, true);
      if (!p) return fail("payroll.period_not_found");
      if (p.status === "approved") return fail("payroll.period_locked");
      if (p.version !== input.version) return fail("conflict.stale");
      if (p.status === input.status) return ok({ periodId: p.id, version: p.version, status: p.status });
      if (input.status === "approved" && p.status !== "in_review") return fail("payroll.period_not_in_review");
      const [row] = await sp
        .update(payrollPeriod)
        .set({ status: input.status, version: sql`${payrollPeriod.version} + 1` })
        .where(and(eq(payrollPeriod.id, p.id), eq(payrollPeriod.version, p.version)))
        .returning({ version: payrollPeriod.version, status: payrollPeriod.status });
      if (!row) return fail("conflict.stale");
      await writeAudit(sp, {
        action: "payroll_period.status_changed",
        entityType: "payroll_period",
        entityId: p.id,
        metadata: { startsOn: p.startsOn, endsOn: p.endsOn, previousStatus: p.status, status: row.status },
        request: deps.request,
      });
      return ok({ periodId: p.id, version: row.version, status: row.status });
    });
  } catch (err) {
    const mapped = mapPayrollError(err, refuser(ctx, "write", null));
    if (mapped) return mapped;
    throw err;
  }
}

/** Deletes an open period without statements (a statement blocks it through pay_statement_period_fk). */
export async function deletePayrollPeriod(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ periodId: string }>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = deletePeriodSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const periodId = input.periodId.toLowerCase();
  try {
    return await tx.transaction(async (sp) => {
      const p = await loadPeriod(sp, periodId, true);
      if (!p) return fail("payroll.period_not_found");
      if (p.status !== "open") return fail("payroll.period_locked");
      if (p.version !== input.version) return fail("conflict.stale");
      const gone = await sp.delete(payrollPeriod).where(and(eq(payrollPeriod.id, p.id), eq(payrollPeriod.version, p.version))).returning({ id: payrollPeriod.id });
      // The delete policy allows `open` only: no row means the period changed meanwhile.
      if (gone.length === 0) return fail("payroll.period_locked");
      await writeAudit(sp, { action: "payroll_period.deleted", entityType: "payroll_period", entityId: p.id, metadata: { startsOn: p.startsOn, endsOn: p.endsOn }, request: deps.request });
      return ok({ periodId: p.id });
    });
  } catch (err) {
    const mapped = mapPayrollError(err, refuser(ctx, "write", null));
    if (mapped) return mapped;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Calculation (AC1 to AC5)
// ---------------------------------------------------------------------------------------------

export type CalculatedPart = {
  statementId: string;
  branchId: string;
  branchName: string;
  teacherId: string;
  teacherName: string;
  outcome: PayStatementBuildOutcome;
  /** Lines for taught sessions (`session_line_count`). */
  taughtLineCount: number;
  unpricedLineCount: number;
  adjustmentLineCount: number;
  /** Taught sessions of the teacher at the branch on no line (an approved statement left them out). */
  unpaidTaughtCount: number;
  totalVnd: number;
  version: number;
};

export type PayrollCalculation = {
  periodId: string;
  scope: "period" | "teacher";
  parts: CalculatedPart[];
  created: number;
  rebuilt: number;
  discarded: number;
  /** Approved parts left alone. */
  approved: number;
  /** Taught sessions left out of approved statements (paid by a correction in a later period, #143). */
  unpaidTaughtCount: number;
  unpricedLineCount: number;
};

type BuildRow = {
  statement_id: string;
  branch_id: string;
  teacher_id: string;
  outcome: PayStatementBuildOutcome;
  session_line_count: number;
  unpriced_line_count: number;
  adjustment_line_count: number;
  unpaid_session_count: number;
  total_vnd: string;
  version: number;
};

const BUILD_ACTION = { created: "pay_statement.built", rebuilt: "pay_statement.rebuilt" } as const;

/**
 * AC1, AC3, AC4: builds the period's draft statements for the caller's branches (all teachers, or one), in one
 * transaction, then writes one audit entry per statement the build touched (not the approved ones left alone).
 * Open and in-review periods are calculated alike (row 226); an approved period is refused (`payroll.period_locked`).
 */
export async function calculatePayrollPeriod(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PayrollCalculation>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = calculatePeriodSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const periodId = parsed.data.periodId.toLowerCase();
  const teacherId = parsed.data.teacherId ? parsed.data.teacherId.toLowerCase() : null;
  const scope = teacherId ? "teacher" : "period";
  try {
    return await tx.transaction(async (sp) => {
      if (teacherId) {
        const [t] = await sp.select({ id: teacher.id }).from(teacher).where(eq(teacher.id, teacherId));
        if (!t) return fail("not_found");
      }
      const built = await sp.execute<BuildRow>(sql`
        select statement_id, branch_id, teacher_id, outcome, session_line_count, unpriced_line_count, adjustment_line_count,
               unpaid_session_count, total_vnd::text as total_vnd, version
        from app_pay_build_statements(${periodId}::uuid, ${teacherId}::uuid)`);
      const rows = [...built];
      const names = await namesOf(sp, rows.map((r) => r.teacher_id), rows.map((r) => r.branch_id));
      const parts: CalculatedPart[] = rows.map((r) => ({
        statementId: r.statement_id,
        branchId: r.branch_id,
        branchName: names.branches.get(r.branch_id) ?? "",
        teacherId: r.teacher_id,
        teacherName: names.teachers.get(r.teacher_id) ?? "",
        outcome: r.outcome,
        taughtLineCount: r.session_line_count,
        unpricedLineCount: r.unpriced_line_count,
        adjustmentLineCount: r.adjustment_line_count,
        unpaidTaughtCount: r.unpaid_session_count,
        totalVnd: Number(r.total_vnd),
        version: r.version,
      }));
      for (const r of rows) {
        if (r.outcome === "approved") continue;
        if (r.outcome === "discarded") {
          await writeAudit(sp, {
            action: "pay_statement.discarded",
            entityType: "pay_statement",
            entityId: r.statement_id,
            branchId: r.branch_id,
            metadata: { periodId, teacherId: r.teacher_id, reason: "empty", lineCount: 0, totalVnd: 0 },
            request: deps.request,
          });
          continue;
        }
        await writeAudit(sp, {
          action: BUILD_ACTION[r.outcome],
          entityType: "pay_statement",
          entityId: r.statement_id,
          branchId: r.branch_id,
          metadata: {
            periodId,
            teacherId: r.teacher_id,
            scope,
            taughtLineCount: r.session_line_count,
            unpricedLineCount: r.unpriced_line_count,
            adjustmentLineCount: r.adjustment_line_count,
            unpaidTaughtCount: r.unpaid_session_count,
            totalVnd: Number(r.total_vnd),
            version: r.version,
          },
          request: deps.request,
        });
      }
      const count = (o: PayStatementBuildOutcome) => parts.filter((p) => p.outcome === o).length;
      return ok({
        periodId,
        scope,
        parts,
        created: count("created"),
        rebuilt: count("rebuilt"),
        discarded: count("discarded"),
        approved: count("approved"),
        unpaidTaughtCount: parts.filter((p) => p.outcome === "approved").reduce((n, p) => n + p.unpaidTaughtCount, 0),
        unpricedLineCount: parts.filter((p) => p.outcome !== "discarded").reduce((n, p) => n + p.unpricedLineCount, 0),
      });
    });
  } catch (err) {
    const mapped = mapPayrollError(err, refuser(ctx, "write", null));
    if (mapped) return mapped;
    throw err;
  }
}

export async function namesOf(tx: Tx, teacherIds: string[], branchIds: string[]): Promise<{ teachers: Map<string, string>; branches: Map<string, string> }> {
  const tIds = [...new Set(teacherIds)];
  const bIds = [...new Set(branchIds)];
  const teachers = new Map<string, string>();
  const branches = new Map<string, string>();
  if (tIds.length > 0) {
    const rows = await tx.execute<{ id: string; name: string }>(sql`select id, full_name as name from teacher where id in (${inUuids(tIds)})`);
    for (const r of rows) teachers.set(r.id, r.name);
  }
  if (bIds.length > 0) {
    const rows = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(sql`${branch.id} in (${inUuids(bIds)})`);
    for (const r of rows) branches.set(r.id, r.name);
  }
  return { teachers, branches };
}

// ---------------------------------------------------------------------------------------------
// Reads: statements
// ---------------------------------------------------------------------------------------------

export type StatementPart = {
  statementId: string;
  branchId: string;
  branchName: string;
  status: PayStatementStatus;
  version: number;
  taughtLineCount: number;
  adjustmentLineCount: number;
  unpricedLineCount: number;
  /** Sum of the lines' amounts, unpriced lines counting 0 (AC5). */
  totalVnd: number;
};

export type TeacherStatementRow = {
  teacherId: string;
  teacherName: string;
  parts: StatementPart[];
  /** Sum of the parts' totals (AC5; nothing stored). */
  totalVnd: number;
  taughtLineCount: number;
  unpricedLineCount: number;
};

export type PayStatementsScreen = {
  period: PeriodRow;
  teachers: TeacherStatementRow[];
  /** The caller holds only some of the center's branches: a teacher may have parts elsewhere that are not shown. */
  limitedToOwnBranches: boolean;
  /** The caller may calculate (owner, accountant, HR) and the period is not approved. */
  canCalculate: boolean;
  /** The caller may open and move periods. */
  canEdit: boolean;
  unpricedLineCount: number;
  grandTotalVnd: number;
  /** Draft parts the caller reads (the approval of the period waits until none is left). */
  draftPartCount: number;
  /** "Duyệt kỳ lương" (#143): in review, the caller may write pay and holds every active branch. */
  canApprovePeriod: boolean;
};

type StatementAggRow = {
  id: string;
  branch_id: string;
  branch_name: string;
  teacher_id: string;
  teacher_name: string;
  status: PayStatementStatus;
  version: number;
  taught: number;
  adjustments: number;
  unpriced: number;
  total: string;
};

/** The period's statements, one row per teacher with their parts (one query grouped by statement), as the caller reads them (AC6). */
export async function listPayStatements(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PayStatementsScreen>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const parsed = listStatementsSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const periodId = parsed.data.periodId.toLowerCase();
  const allReadable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  let readable = allReadable;
  if (parsed.data.branchId) {
    const b = parsed.data.branchId.toLowerCase();
    authorizePayroll(ctx, "read", b);
    readable = [b];
  }
  const period = await loadPeriod(tx, periodId);
  if (!period) return fail("payroll.period_not_found");
  const canEdit = allowedBranchIdsFor(ctx, "write", "teacher_pay").length > 0;
  const rows = await tx.execute<StatementAggRow>(sql`
    select s.id, s.branch_id, b.name as branch_name, s.teacher_id, t.full_name as teacher_name, s.status, s.version,
           count(l.id) filter (where l.kind = 'session')::int as taught,
           count(l.id) filter (where l.kind = 'adjustment')::int as adjustments,
           count(l.id) filter (where l.kind = 'session' and l.amount_vnd is null)::int as unpriced,
           coalesce(sum(l.amount_vnd), 0)::text as total
    from pay_statement s
    join branch b on b.tenant_id = s.tenant_id and b.id = s.branch_id
    join teacher t on t.tenant_id = s.tenant_id and t.id = s.teacher_id
    left join pay_statement_line l on l.tenant_id = s.tenant_id and l.statement_id = s.id
    where s.period_id = ${periodId}::uuid and s.branch_id in (${inUuids(readable)})
    group by s.id, b.name, t.id, t.full_name
    order by t.full_name, t.id, b.name`);
  const byTeacher = new Map<string, TeacherStatementRow>();
  for (const r of rows) {
    const part: StatementPart = {
      statementId: r.id,
      branchId: r.branch_id,
      branchName: r.branch_name,
      status: r.status,
      version: r.version,
      taughtLineCount: r.taught,
      adjustmentLineCount: r.adjustments,
      unpricedLineCount: r.unpriced,
      totalVnd: Number(r.total),
    };
    const row = byTeacher.get(r.teacher_id) ?? { teacherId: r.teacher_id, teacherName: r.teacher_name, parts: [], totalVnd: 0, taughtLineCount: 0, unpricedLineCount: 0 };
    row.parts.push(part);
    row.totalVnd += part.totalVnd;
    row.taughtLineCount += part.taughtLineCount;
    row.unpricedLineCount += part.unpricedLineCount;
    byTeacher.set(r.teacher_id, row);
  }
  const teachers = [...byTeacher.values()];
  const limitedToOwnBranches = allReadable.length < (await activeBranchCount(tx));
  return ok({
    period,
    teachers,
    limitedToOwnBranches,
    draftPartCount: teachers.reduce((n, t) => n + t.parts.filter((p) => p.status === "draft").length, 0),
    canApprovePeriod: canEdit && period.status === "in_review" && !limitedToOwnBranches,
    canCalculate: canEdit && period.status !== "approved",
    canEdit,
    unpricedLineCount: teachers.reduce((n, t) => n + t.unpricedLineCount, 0),
    grandTotalVnd: teachers.reduce((n, t) => n + t.totalVnd, 0),
  });
}

export type StatementLine = {
  id: string;
  kind: PayStatementLineKind;
  /** Session lines: the local day and start/end time of the session, its class; null on adjustments. */
  sessionDay: string | null;
  startTime: string | null;
  endTime: string | null;
  className: string | null;
  /** The teacher covered the session for another (defaults row 40). */
  substitute: boolean;
  unit: PayRateUnit | null;
  /** Sessions (per_session) or minutes (per_hour). */
  quantity: number | null;
  rateVnd: number | null;
  /** NULL on a session line with no rate (unpriced, AC2). */
  amountVnd: number | null;
  unpriced: boolean;
  note: string | null;
};

/** `canWrite`: the caller adds, removes and approves at this part's branch (owner, accountant or HR of the branch). */
export type StatementPartDetail = StatementPart & { lines: StatementLine[]; canWrite: boolean };

/** A branch the caller may add an adjustment at: the version of the draft part there, or null when none exists yet (#143). */
export type AdjustmentBranch = { id: string; name: string; statementVersion: number | null };

export type PayStatementDetail = {
  period: { id: string; startsOn: string; endsOn: string; status: PayrollPeriodStatus; version: number };
  teacher: { id: string; fullName: string };
  parts: StatementPartDetail[];
  totalVnd: number;
  unpricedLineCount: number;
  limitedToOwnBranches: boolean;
  canCalculate: boolean;
  /** Branches the caller may add a bonus or deduction at (an approved part or an approved period closes it). */
  adjustmentBranches: AdjustmentBranch[];
  timeZone: string;
};

type LineRow = {
  id: string;
  statement_id: string;
  kind: PayStatementLineKind;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  class_name: string | null;
  substitute: boolean | null;
  unit: PayRateUnit | null;
  quantity: number | null;
  rate_vnd: string | null;
  amount_vnd: string | null;
  note: string | null;
};

const hhmm = (d: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** One teacher's parts of the period the caller reads, each with its lines by session start, adjustments last. */
export async function getPayStatement(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PayStatementDetail>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const parsed = getStatementSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const periodId = parsed.data.periodId.toLowerCase();
  const teacherId = parsed.data.teacherId.toLowerCase();
  const readable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  const period = await loadPeriod(tx, periodId);
  if (!period) return fail("payroll.period_not_found");
  const [t] = await tx.select({ id: teacher.id, fullName: teacher.fullName }).from(teacher).where(eq(teacher.id, teacherId));
  if (!t) return fail("pay_statement.not_found");
  const statements = await tx.execute<{ id: string; branch_id: string; branch_name: string; status: PayStatementStatus; version: number }>(sql`
    select s.id, s.branch_id, b.name as branch_name, s.status, s.version
    from pay_statement s join branch b on b.tenant_id = s.tenant_id and b.id = s.branch_id
    where s.period_id = ${periodId}::uuid and s.teacher_id = ${teacherId}::uuid and s.branch_id in (${inUuids(readable)})
    order by b.name, s.id`);
  if (statements.length === 0) return fail("pay_statement.not_found");
  const lineRows = await tx.execute<LineRow>(sql`
    select l.id, l.statement_id, l.kind, cs.starts_at, cs.ends_at, c.name as class_name,
           (cs.substitute_teacher_id = l.teacher_id) as substitute,
           l.unit, l.quantity, l.rate_vnd::text as rate_vnd, l.amount_vnd::text as amount_vnd, l.note
    from pay_statement_line l
    left join class_session cs on cs.tenant_id = l.tenant_id and cs.id = l.class_session_id
    left join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
    where l.statement_id in (${inUuids(statements.map((s) => s.id))})
    order by (l.kind = 'adjustment'), cs.starts_at, l.created_at, l.id`);
  const { timeZone } = await tenantToday(deps, ctx.tenantId);
  const byStatement = new Map<string, StatementLine[]>();
  for (const r of lineRows) {
    const start = r.starts_at ? new Date(r.starts_at) : null;
    const end = r.ends_at ? new Date(r.ends_at) : null;
    const line: StatementLine = {
      id: r.id,
      kind: r.kind,
      sessionDay: start ? todayIn(timeZone, start) : null,
      startTime: start ? hhmm(start, timeZone) : null,
      endTime: end ? hhmm(end, timeZone) : null,
      className: r.class_name,
      substitute: r.substitute === true,
      unit: r.unit,
      quantity: r.quantity,
      rateVnd: r.rate_vnd === null ? null : Number(r.rate_vnd),
      amountVnd: r.amount_vnd === null ? null : Number(r.amount_vnd),
      unpriced: r.kind === "session" && r.amount_vnd === null,
      note: r.note,
    };
    const list = byStatement.get(r.statement_id) ?? [];
    list.push(line);
    byStatement.set(r.statement_id, list);
  }
  const parts: StatementPartDetail[] = statements.map((s) => {
    const lines = byStatement.get(s.id) ?? [];
    return {
      canWrite: false,
      statementId: s.id,
      branchId: s.branch_id,
      branchName: s.branch_name,
      status: s.status,
      version: s.version,
      taughtLineCount: lines.filter((l) => l.kind === "session").length,
      adjustmentLineCount: lines.filter((l) => l.kind === "adjustment").length,
      unpricedLineCount: lines.filter((l) => l.unpriced).length,
      totalVnd: lines.reduce((n, l) => n + (l.amountVnd ?? 0), 0),
      lines,
    };
  });
  const writable = allowedBranchIdsFor(ctx, "write", "teacher_pay");
  const canEdit = writable.length > 0;
  let adjustmentBranches: AdjustmentBranch[] = [];
  if (canEdit && period.status !== "approved") {
    const open = await tx.execute<{ id: string; name: string }>(sql`select id, name from branch where status = 'active' and id in (${inUuids(writable)}) order by name, id`);
    adjustmentBranches = open
      .filter((b) => !parts.some((p) => p.branchId === b.id && p.status === "approved"))
      .map((b) => ({ id: b.id, name: b.name, statementVersion: parts.find((p) => p.branchId === b.id)?.version ?? null }));
  }
  return ok({
    period,
    teacher: t,
    parts: parts.map((p) => ({ ...p, canWrite: writable.includes(p.branchId) })),
    adjustmentBranches,
    totalVnd: parts.reduce((n, p) => n + p.totalVnd, 0),
    unpricedLineCount: parts.reduce((n, p) => n + p.unpricedLineCount, 0),
    limitedToOwnBranches: readable.length < (await activeBranchCount(tx)),
    canCalculate: canEdit && period.status !== "approved",
    timeZone,
  });
}

// ---------------------------------------------------------------------------------------------
// Pay statements waiting for approval, across periods (issue #163: the owner's approvals inbox)
// ---------------------------------------------------------------------------------------------

/** Draft parts of one period at one branch, in a period that is in review. */
export type PayApprovalGroup = {
  periodId: string;
  startsOn: string;
  endsOn: string;
  branchId: string;
  branchName: string;
  /** Draft parts (one per teacher) the caller reads here. */
  partCount: number;
  /** Sum of the parts' totals, unpriced lines counting 0. */
  totalVnd: number;
  unpricedLineCount: number;
  /** The draft parts with the version each had when read: what `approvePayStatements` takes. */
  parts: { statementId: string; version: number }[];
  /** ISO, UTC: when the period last changed (it was put in review). */
  requestedAt: string;
  /** The caller may approve (writes pay at the branch). Unpriced lines still make the database refuse. */
  canApprove: boolean;
};

type ApprovalGroupRow = {
  period_id: string;
  starts_on: string;
  ends_on: string;
  period_updated_at: string;
  branch_id: string;
  branch_name: string;
  statement_id: string;
  version: number;
  unpriced: number;
  total: string;
};

/**
 * The draft pay statement parts of periods in review, grouped by period and branch, oldest period first. Read-only,
 * one statement (the pay_statement_tenant_branch_period_idx index). Needs `read teacher_pay` (the screens of the
 * owner's inbox check the owner before calling); `periodId` and `branchId` narrow it. A branch the caller does not
 * hold is refused (403, audited).
 */
export async function listPayStatementsAwaitingApproval(
  deps: PayrollDeps,
  ctx: PermissionContext,
  raw: { periodId?: string | null; branchId?: string | null } = {},
): Promise<Result<{ groups: PayApprovalGroup[] }>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const uuid = /^[0-9a-f-]{36}$/i;
  if ((raw.periodId && !uuid.test(raw.periodId)) || (raw.branchId && !uuid.test(raw.branchId))) return fail("validation.invalid");
  let readable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  if (raw.branchId) {
    authorizePayroll(ctx, "read", raw.branchId.toLowerCase());
    readable = [raw.branchId.toLowerCase()];
  }
  if (readable.length === 0) return ok({ groups: [] });
  const writable = new Set(allowedBranchIdsFor(ctx, "write", "teacher_pay"));
  const rows = await tx.execute<ApprovalGroupRow>(sql`
    select p.id::text as period_id, p.starts_on::text as starts_on, p.ends_on::text as ends_on,
           to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as period_updated_at,
           s.branch_id::text as branch_id, b.name as branch_name, s.id::text as statement_id, s.version::int as version,
           count(l.id) filter (where l.kind = 'session' and l.amount_vnd is null)::int as unpriced,
           coalesce(sum(l.amount_vnd), 0)::text as total
    from payroll_period p
    join pay_statement s on s.tenant_id = p.tenant_id and s.period_id = p.id and s.status = 'draft'
    join branch b on b.tenant_id = s.tenant_id and b.id = s.branch_id
    left join pay_statement_line l on l.tenant_id = s.tenant_id and l.statement_id = s.id
    where p.tenant_id = ${ctx.tenantId}::uuid and p.status = 'in_review' and s.branch_id in (${inUuids(readable)})
      ${raw.periodId ? sql`and p.id = ${raw.periodId.toLowerCase()}::uuid` : sql``}
    group by p.id, b.id, s.id
    order by p.starts_on asc, b.name, s.id`);
  const groups = new Map<string, PayApprovalGroup>();
  for (const r of rows) {
    const key = `${r.period_id}_${r.branch_id}`;
    const g = groups.get(key) ?? {
      periodId: r.period_id,
      startsOn: r.starts_on,
      endsOn: r.ends_on,
      branchId: r.branch_id,
      branchName: r.branch_name,
      partCount: 0,
      totalVnd: 0,
      unpricedLineCount: 0,
      parts: [],
      requestedAt: r.period_updated_at,
      canApprove: writable.has(r.branch_id),
    };
    g.partCount += 1;
    g.totalVnd += Number(r.total);
    g.unpricedLineCount += r.unpriced;
    g.parts.push({ statementId: r.statement_id, version: r.version });
    groups.set(key, g);
  }
  return ok({ groups: [...groups.values()] });
}
