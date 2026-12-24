// Reviewing and approving pay statements (issue #143, slice C; architecture.md "Migrated: pay statement review and
// approval"; defaults rows 13, 64, 211 and 239). Rules:
// - Who: adjusting and approving need `write teacher_pay` at the part's branch (owner, accountant and HR of the
//   branch). Branch managers, teachers and sales are refused (403, audited by the entry point) before anything is
//   looked up. The database checks the same again (restricted_pay_* policies, app_pay_approve_statements).
// - AC1: a bonus or deduction (amount and a required note, row 64) is a signed `adjustment` line on the teacher's draft
//   part at one branch; the part is created when the branch has none yet. The database raises the
//   part's `version` on every line added or removed (0169, #317), so an approver who looked at the old figures is
//   refused (`conflict.stale`) and reloads. A correction may name the earlier line it corrects (row 212).
// - AC2: approval locks the parts (all or nothing, one statement) and writes one `pay_statement.approved` entry each.
//   Defaults row 211: each branch's part is approved by a pay writer of that branch; "Duyệt" approves every part the
//   approver holds. A negative total can be approved; nothing carries over (row 239).
// - Audit metadata never carries the note text, a name or a line's contents (src/lib/audit/metadata.ts).
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { PayAdjustmentKind } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { authorizePayroll } from "./access";
import { addAdjustmentSchema, approveStatementsSchema, listCorrectableSchema, removeAdjustmentSchema } from "./form";
import { inUuids, invalid, loadPeriod, mapPayrollError, pgError, refuser, type PayrollDeps } from "./service";

/** The part's version as the database left it after a line change (triggers of 0169). */
async function versionOf(tx: Tx, statementId: string): Promise<number> {
  const [row] = await tx.execute<{ version: number }>(sql`select version from pay_statement where id = ${statementId}::uuid`);
  return row.version;
}

// ---------------------------------------------------------------------------------------------
// Adding an adjustment (AC1)
// ---------------------------------------------------------------------------------------------

export type AdjustmentAdded = {
  statementId: string;
  lineId: string;
  /** The part's version after the change. */
  version: number;
  /** The draft part was created for this adjustment (the branch had none). */
  statementCreated: boolean;
};

/**
 * AC1: adds a bonus or deduction (stored signed, a deduction negative) with its note to the teacher's part at the
 * branch. One transaction: the part is locked FOR UPDATE (or created), the line inserted (which raises the version, 0169),
 * the entry `pay_statement.adjustment_added` written. `correctsLineId` (optional, defaults row 212): the line this one
 * corrects, of an approved statement of the same teacher and branch in an earlier period; anything else answers
 * `pay_statement.correction_invalid`, whatever the reason (the caller is not told whether the line exists).
 */
export async function addPayAdjustment(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<AdjustmentAdded>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = addAdjustmentSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const periodId = input.periodId.toLowerCase();
  const teacherId = input.teacherId.toLowerCase();
  const branchId = input.branchId.toLowerCase();
  authorizePayroll(ctx, "write", branchId);
  const correctsLineId = input.correctsLineId?.toLowerCase() ?? null;
  const signed = input.kind === "deduction" ? -input.amountVnd : input.amountVnd;
  try {
    return await tx.transaction(async (sp) => {
      const period = await loadPeriod(sp, periodId);
      if (!period) return fail("payroll.period_not_found");
      if (period.status === "approved") return fail("payroll.period_locked");
      const [t] = await sp.execute<{ id: string }>(sql`select id from teacher where id = ${teacherId}::uuid`);
      if (!t) return fail("not_found");
      const [b] = await sp.execute<{ id: string }>(sql`select id from branch where id = ${branchId}::uuid and status = 'active'`);
      if (!b) return fail("not_found");
      const [found] = await sp.execute<{ id: string; status: "draft" | "approved"; version: number }>(sql`
        select id, status, version from pay_statement
        where period_id = ${periodId}::uuid and teacher_id = ${teacherId}::uuid and branch_id = ${branchId}::uuid
        for update`);
      if (correctsLineId) {
        // The database checks the same (pay_statement_line_correction and the branch and teacher foreign key).
        const [corrected] = await sp.execute<{ id: string }>(sql`
          select l.id from pay_statement_line l
          join pay_statement s on s.tenant_id = l.tenant_id and s.id = l.statement_id and s.status = 'approved'
          join payroll_period p on p.tenant_id = s.tenant_id and p.id = s.period_id
          where l.id = ${correctsLineId}::uuid and l.teacher_id = ${teacherId}::uuid and l.branch_id = ${branchId}::uuid
            and p.starts_on < ${period.startsOn}::date`);
        if (!corrected) return fail("pay_statement.correction_invalid");
      }
      let statementId: string;
      let statementCreated = false;
      if (!found) {
        if (input.statementVersion !== null) return fail("conflict.stale");
        const [made] = await sp.execute<{ id: string }>(sql`
          insert into pay_statement (tenant_id, branch_id, period_id, teacher_id)
          values (${ctx.tenantId}::uuid, ${branchId}::uuid, ${periodId}::uuid, ${teacherId}::uuid)
          on conflict on constraint pay_statement_tenant_period_teacher_branch_key do nothing
          returning id`);
        // Someone else created it between our read and insert: reload.
        if (!made) return fail("conflict.stale");
        statementId = made.id;
        statementCreated = true;
      } else {
        if (found.status !== "draft") return fail("pay_statement.locked");
        if (found.version !== input.statementVersion) return fail("conflict.stale");
        statementId = found.id;
      }
      const [line] = await sp.execute<{ id: string }>(sql`
        insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note, corrects_line_id)
        values (${ctx.tenantId}::uuid, ${branchId}::uuid, ${statementId}::uuid, ${teacherId}::uuid, 'adjustment', ${signed}, ${input.note}, ${correctsLineId}::uuid)
        returning id`);
      const version = await versionOf(sp, statementId);
      await writeAudit(sp, {
        action: "pay_statement.adjustment_added",
        entityType: "pay_statement",
        entityId: statementId,
        branchId,
        metadata: { periodId, teacherId, lineId: line.id, kind: input.kind, amountVnd: signed, correctsLineId, statementCreated, statementDiscarded: false, version },
        request: deps.request,
      });
      return ok({ statementId, lineId: line.id, version, statementCreated });
    });
  } catch (err) {
    const mapped = mapPayrollError(err, refuser(ctx, "write", branchId));
    if (mapped) return mapped;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Lines an adjustment may correct (#317 AC3, screen)
// ---------------------------------------------------------------------------------------------

/** One line of an approved statement of an earlier period, as the "Dòng cần sửa" select lists it. */
export type CorrectableLine = {
  id: string;
  branchId: string;
  periodId: string;
  periodStartsOn: string;
  periodEndsOn: string;
  kind: "session" | "adjustment";
  /** Session lines: the day taught (tenant time zone) and the class. */
  sessionDay: string | null;
  className: string | null;
  /** Signed: a deduction is negative. */
  amountVnd: number;
  note: string | null;
};

/** The most lines listed; newest period first, so the cap only cuts the oldest history. */
export const MAX_CORRECTABLE_LINES = 300;

/**
 * Read side of `correctsLineId`: the lines of the teacher's approved statements in periods that start before the given
 * period, at the branches the caller may write pay at (the same rule `addPayAdjustment` applies, which stays the
 * authority). Needs `write teacher_pay`: owner, accountant and HR of the branch; others are refused (403, audited by the
 * entry point) and a branch the caller does not hold is never listed. Row security hides the rest (restricted_pay_*).
 * Newest period first, then by day taught and creation.
 */
export async function listCorrectableLines(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ lines: CorrectableLine[] }>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = listCorrectableSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const periodId = parsed.data.periodId.toLowerCase();
  const teacherId = parsed.data.teacherId.toLowerCase();
  const writable = allowedBranchIdsFor(ctx, "write", "teacher_pay");
  if (writable.length === 0) return ok({ lines: [] });
  const period = await loadPeriod(tx, periodId);
  if (!period) return fail("payroll.period_not_found");
  const { timeZone } = await tenantToday(deps, ctx.tenantId);
  const rows = await tx.execute<{
    id: string;
    branch_id: string;
    period_id: string;
    starts_on: string;
    ends_on: string;
    kind: "session" | "adjustment";
    starts_at: Date | string | null;
    class_name: string | null;
    amount_vnd: string | null;
    note: string | null;
  }>(sql`
    select l.id, l.branch_id, p.id as period_id, p.starts_on::text as starts_on, p.ends_on::text as ends_on, l.kind,
           cs.starts_at, c.name as class_name, l.amount_vnd::text as amount_vnd, l.note
    from pay_statement_line l
    join pay_statement s on s.tenant_id = l.tenant_id and s.id = l.statement_id and s.status = 'approved'
    join payroll_period p on p.tenant_id = s.tenant_id and p.id = s.period_id
    left join class_session cs on cs.tenant_id = l.tenant_id and cs.id = l.class_session_id
    left join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
    where l.teacher_id = ${teacherId}::uuid and l.branch_id in (${inUuids(writable)})
      and p.starts_on < ${period.startsOn}::date and l.amount_vnd is not null
    order by p.starts_on desc, l.branch_id, cs.starts_at, l.created_at, l.id
    limit ${MAX_CORRECTABLE_LINES}`);
  return ok({
    lines: [...rows].map((r) => ({
      id: r.id,
      branchId: r.branch_id,
      periodId: r.period_id,
      periodStartsOn: r.starts_on,
      periodEndsOn: r.ends_on,
      kind: r.kind,
      sessionDay: r.starts_at ? todayIn(timeZone, new Date(r.starts_at)) : null,
      className: r.class_name,
      amountVnd: Number(r.amount_vnd),
      note: r.note,
    })),
  });
}

// ---------------------------------------------------------------------------------------------
// Removing an adjustment (AC1)
// ---------------------------------------------------------------------------------------------

export type AdjustmentRemoved = {
  statementId: string;
  /** The part's version after the change; null when the part had no line left and was discarded. */
  version: number | null;
  statementDiscarded: boolean;
};

/**
 * Removes an adjustment line from a draft part. A part left with no line is discarded (`pay_statement.discarded`,
 * reason `empty`), otherwise the database has raised its version (0169). Entry `pay_statement.adjustment_removed`.
 */
export async function removePayAdjustment(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<AdjustmentRemoved>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = removeAdjustmentSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const lineId = input.lineId.toLowerCase();
  try {
    return await tx.transaction(async (sp) => {
      const [line] = await sp.execute<{ id: string; statement_id: string; branch_id: string; teacher_id: string; kind: string; amount_vnd: string | null; corrects_line_id: string | null; period_id: string }>(sql`
        select l.id, l.statement_id, l.branch_id, l.teacher_id, l.kind, l.amount_vnd::text as amount_vnd, l.corrects_line_id, s.period_id
        from pay_statement_line l join pay_statement s on s.tenant_id = l.tenant_id and s.id = l.statement_id
        where l.id = ${lineId}::uuid`);
      // A line the caller cannot read, or a session line, is "not found" (which one is not said).
      if (!line || line.kind !== "adjustment") return fail("pay_statement.not_found");
      authorizePayroll(ctx, "write", line.branch_id);
      const [part] = await sp.execute<{ id: string; status: "draft" | "approved"; version: number }>(sql`select id, status, version from pay_statement where id = ${line.statement_id}::uuid for update`);
      if (!part) return fail("pay_statement.not_found");
      if (part.status !== "draft") return fail("pay_statement.locked");
      if (part.version !== input.statementVersion) return fail("conflict.stale");
      const gone = await sp.execute<{ id: string }>(sql`delete from pay_statement_line where id = ${lineId}::uuid returning id`);
      if (gone.length === 0) return fail("pay_statement.locked");
      const [left] = await sp.execute<{ n: number }>(sql`select count(*)::int as n from pay_statement_line where statement_id = ${part.id}::uuid`);
      const amountVnd = Number(line.amount_vnd ?? 0);
      const kind: PayAdjustmentKind = amountVnd < 0 ? "deduction" : "bonus";
      const discard = left.n === 0;
      let version: number | null = null;
      if (discard) {
        await sp.execute(sql`delete from pay_statement where id = ${part.id}::uuid`);
      } else {
        version = await versionOf(sp, part.id);
      }
      await writeAudit(sp, {
        action: "pay_statement.adjustment_removed",
        entityType: "pay_statement",
        entityId: part.id,
        branchId: line.branch_id,
        metadata: {
          periodId: line.period_id,
          teacherId: line.teacher_id,
          lineId,
          kind,
          amountVnd,
          correctsLineId: line.corrects_line_id,
          statementCreated: false,
          statementDiscarded: discard,
          ...(version === null ? {} : { version }),
        },
        request: deps.request,
      });
      if (discard) {
        await writeAudit(sp, {
          action: "pay_statement.discarded",
          entityType: "pay_statement",
          entityId: part.id,
          branchId: line.branch_id,
          metadata: { periodId: line.period_id, teacherId: line.teacher_id, reason: "empty", lineCount: 0, totalVnd: 0 },
          request: deps.request,
        });
      }
      return ok({ statementId: part.id, version, statementDiscarded: discard });
    });
  } catch (err) {
    const mapped = mapPayrollError(err, refuser(ctx, "write", null));
    if (mapped) return mapped;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Approving (AC2)
// ---------------------------------------------------------------------------------------------

export type ApprovedPart = {
  statementId: string;
  periodId: string;
  branchId: string;
  teacherId: string;
  lineCount: number;
  taughtLineCount: number;
  adjustmentLineCount: number;
  /** Sum of the lines (may be negative, defaults row 239). */
  totalVnd: number;
  /** The version after approval (the version the approver saw + 1). */
  version: number;
  approvedAt: string;
};

type ApprovedRow = {
  statement_id: string;
  period_id: string;
  branch_id: string;
  teacher_id: string;
  line_count: number;
  session_line_count: number;
  adjustment_line_count: number;
  total_vnd: string;
  version: number;
  approved_at: Date | string;
};

/**
 * AC2: approves the given draft parts through `app_pay_approve_statements` (all or nothing: the parts are locked in id
 * order, versions checked, the guard refuses an unpriced line or an outdated rate), then writes one
 * `pay_statement.approved` entry per part, in the same transaction. A refusal that names a part answers with that
 * part's `branchId` in `error.meta`, so the screen can say which branch to fix.
 */
export async function approvePayStatements(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ approved: ApprovedPart[] }>> {
  const { tx } = deps;
  authorizePayroll(ctx, "write");
  const parsed = approveStatementsSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const parts = parsed.data.parts.map((p) => ({ statementId: p.statementId.toLowerCase(), version: p.version }));
  if (new Set(parts.map((p) => p.statementId)).size !== parts.length) return fail("validation.invalid");
  let branchOf = new Map<string, string>();
  try {
    return await tx.transaction(async (sp) => {
      // The caller's own view of the parts: a part it cannot read is not found; one at a branch it may not write is refused.
      const known = await sp.execute<{ id: string; branch_id: string }>(sql`select id, branch_id from pay_statement where id in (${inUuids(parts.map((p) => p.statementId))})`);
      branchOf = new Map(known.map((k) => [k.id, k.branch_id]));
      if (known.length !== parts.length) return fail("pay_statement.not_found");
      for (const k of known) authorizePayroll(ctx, "write", k.branch_id);
      const ids = sql.join(parts.map((p) => sql`${p.statementId}::uuid`), sql`, `);
      const versions = sql.join(parts.map((p) => sql`${p.version}::integer`), sql`, `);
      const rows = await sp.execute<ApprovedRow>(sql`
        select statement_id, period_id, branch_id, teacher_id, line_count, session_line_count, adjustment_line_count,
               total_vnd::text as total_vnd, version, approved_at
        from app_pay_approve_statements(array[${ids}]::uuid[], array[${versions}]::integer[])`);
      const approved: ApprovedPart[] = [...rows].map((r) => ({
        statementId: r.statement_id,
        periodId: r.period_id,
        branchId: r.branch_id,
        teacherId: r.teacher_id,
        lineCount: r.line_count,
        taughtLineCount: r.session_line_count,
        adjustmentLineCount: r.adjustment_line_count,
        totalVnd: Number(r.total_vnd),
        version: r.version,
        approvedAt: new Date(r.approved_at).toISOString(),
      }));
      for (const a of approved) {
        await writeAudit(sp, {
          action: "pay_statement.approved",
          entityType: "pay_statement",
          entityId: a.statementId,
          branchId: a.branchId,
          metadata: { periodId: a.periodId, teacherId: a.teacherId, lineCount: a.lineCount, taughtLineCount: a.taughtLineCount, adjustmentLineCount: a.adjustmentLineCount, totalVnd: a.totalVnd, version: a.version },
          request: deps.request,
        });
      }
      return ok({ approved });
    });
  } catch (err) {
    const c = pgError(err);
    const result = mapPayrollError(err, refuser(ctx, "write", null));
    if (result && !result.ok && (result.error.code === "pay_statement.unpriced" || result.error.code === "pay_statement.needs_recalculation")) {
      // DETAIL names the refused part; its branch is the one to fix.
      const branchId = c.detail ? branchOf.get(c.detail) : undefined;
      return branchId ? fail(result.error.code, { meta: { branchId } }) : result;
    }
    if (result) return result;
    throw err;
  }
}
