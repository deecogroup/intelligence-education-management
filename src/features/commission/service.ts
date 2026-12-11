// Commission read side (issue #152, slice D; architecture.md "Migrated: commission reversal fix";
// defaults rows 9, 34, 36, 165-168). Rules:
// - Who: sales read only their own lines; branch managers and accountants the lines of their branches;
//   the owner all (permission map `commission`, database: restricted_commission_select). HR and teachers
//   get 403 (ForbiddenError, audited by the entry point) before anything is looked up. A salesperson who
//   asks for someone else's lines gets 403 (reason `own`).
// - Reads run in the caller's own transaction (row-level security); nothing here uses the system actor.
// - Lines are filtered by `earned_on`, a date in the center's time zone: a month is a plain date range.
//   The unassigned list filters `payment.paid_at` with the UTC instants of the month's local bounds.
// - Every kind is summed: voids and refunds are negative lines, so they lower the total of the month
//   they were made in (AC2).
// - Defaults row 167: the rate and fixed amount of a line are hidden from sales unless the center turns
//   on `commission.sales_see_rules`.
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db";
import { fail, ok, type Result } from "@/lib/errors";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { commissionScope, salesMaySeeRuleColumns, unassignedBranchIds } from "./access";
import { linesSchema, monthOfDate, monthUtcBounds, parseMonth, spanDateBounds, summarySchema, unassignedSchema } from "./form";

/** `today`: the tenant's date and zone when the caller already has them (saves a lookup). */
export type CommissionDeps = { tx: Tx; now?: () => Date; today?: { today: string; timeZone: string } };

export type LineEnrolmentKind = "new" | "renewal";
export type CommissionKind = "payment" | "payment_void" | "refund";

export type CommissionSummaryRow = {
  branchId: string;
  branchName: string;
  salesUserId: string;
  salesName: string;
  baseVnd: number;
  amountVnd: number;
  lineCount: number;
};
export type CommissionSummary = {
  /** `YYYY-MM`. */
  month: string;
  rows: CommissionSummaryRow[];
  totals: { baseVnd: number; amountVnd: number };
  /** Accrual requests still waiting for the job (the "updates within about 5 minutes" note). */
  pendingCount: number;
};

export type CommissionLineItem = {
  id: string;
  earnedOn: string;
  kind: CommissionKind;
  branchId: string;
  enrolmentId: string;
  studentName: string;
  /** The student moved out of the viewer's branches and no name copy is readable: show a neutral label. */
  studentMovedAway: boolean;
  courseName: string;
  receiptNumber: string | null;
  baseVnd: number;
  amountVnd: number;
  enrolmentKind: LineEnrolmentKind;
  percentBp: number | null;
  fixedVnd: number | null;
};

export type UnassignedPayment = {
  paymentId: string;
  /** ISO, UTC. */
  paidAt: string;
  amountVnd: number;
  branchId: string;
  branchName: string;
  enrolmentId: string;
  studentId: string;
  studentName: string;
  /** See CommissionLineItem.studentMovedAway. */
  studentMovedAway: boolean;
  courseName: string;
  receiptNumber: string | null;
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

/** The requested month, or the current one in the center's time zone; null when it is not a month. */
async function resolveMonth(deps: CommissionDeps, ctx: PermissionContext, raw: string | undefined): Promise<{ month: string; zone: string } | null> {
  const { today, timeZone } = deps.today ?? (await tenantToday(deps, ctx.tenantId));
  if (raw === undefined || raw === "") return { month: monthOfDate(today), zone: timeZone };
  const month = parseMonth(raw);
  return month ? { month, zone: timeZone } : null;
}

// ---------------------------------------------------------------------------------------------

/**
 * The month's commission per salesperson and branch (sales: their own rows only: the running total of
 * "My commission"), the totals, and how many accrual requests are still pending.
 */
export async function getCommissionSummary(deps: CommissionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<CommissionSummary>> {
  const { tx } = deps;
  const parsed = summarySchema.safeParse(raw ?? {});
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  // The role first, so a refused role is a 403 whatever else is wrong with the input.
  const scope = commissionScope(ctx, typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  if (!parsed.success) return fail("validation.invalid");
  const when = await resolveMonth(deps, ctx, parsed.data.month);
  if (!when) return fail("commission.month_invalid");
  const branchIds = parsed.data.branchId ? [parsed.data.branchId.toLowerCase()] : scope.branchIds;
  const { from, toExclusive } = spanDateBounds(when.month, parsed.data.span);
  const own = scope.ownUserId ? sql`and l.sales_user_id = ${scope.ownUserId}::uuid` : sql``;

  const rows = await run<{ branch_id: string; branch_name: string; sales_user_id: string; sales_name: string; base: string; amount: string; n: string }>(
    tx,
    sql`select l.branch_id, b.name as branch_name, l.sales_user_id, u.full_name as sales_name,
               sum(l.base_vnd)::bigint as base, sum(l.amount_vnd)::bigint as amount, count(*) as n
          from commission_line l
          join branch b on b.tenant_id = l.tenant_id and b.id = l.branch_id
          join app_user u on u.tenant_id = l.tenant_id and u.id = l.sales_user_id
         where l.tenant_id = ${ctx.tenantId}::uuid and l.branch_id = any(${uuidArray(branchIds)})
           and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date ${own}
         group by l.branch_id, b.name, l.sales_user_id, u.full_name
         order by b.name, u.full_name, l.sales_user_id`,
  );
  const summaryRows: CommissionSummaryRow[] = rows.map((r) => ({
    branchId: r.branch_id,
    branchName: r.branch_name,
    salesUserId: r.sales_user_id,
    salesName: r.sales_name,
    baseVnd: vnd(r.base),
    amountVnd: vnd(r.amount),
    lineCount: vnd(r.n),
  }));
  const totals = summaryRows.reduce((t, r) => ({ baseVnd: t.baseVnd + r.baseVnd, amountVnd: t.amountVnd + r.amountVnd }), { baseVnd: 0, amountVnd: 0 });
  if (!Number.isSafeInteger(totals.baseVnd) || !Number.isSafeInteger(totals.amountVnd)) throw new Error("commission total is not a safe integer");

  // Pending requests: those on the caller's own enrolments (sales) or at the caller's branches.
  const [pending] = await run<{ n: string }>(
    tx,
    scope.ownUserId
      ? sql`select count(*) as n
              from commission_accrual_job j
              left join payment p on p.tenant_id = j.tenant_id and p.id = j.payment_id
              left join refund rf on rf.tenant_id = j.tenant_id and rf.id = j.refund_id
              join enrolment e on e.tenant_id = j.tenant_id and e.id = coalesce(p.enrolment_id, rf.enrolment_id)
             where j.tenant_id = ${ctx.tenantId}::uuid and j.status = 'pending' and j.branch_id = any(${uuidArray(branchIds)})
               and e.salesperson_user_id = ${scope.ownUserId}::uuid`
      : sql`select count(*) as n from commission_accrual_job j
             where j.tenant_id = ${ctx.tenantId}::uuid and j.status = 'pending' and j.branch_id = any(${uuidArray(branchIds)})`,
  );
  return ok({ month: when.month, rows: summaryRows, totals, pendingCount: vnd(pending?.n ?? 0) });
}

// ---------------------------------------------------------------------------------------------

/** The month's commission lines, newest first. Sales: their own only (another `salesUserId` is a 403). */
export async function listCommissionLines(deps: CommissionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ lines: CommissionLineItem[] }>> {
  const { tx } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  const scope = commissionScope(ctx, typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  const parsed = linesSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const requested = parsed.data.salesUserId?.toLowerCase() ?? null;
  // Sales see their own lines and nobody else's (reason `own`), however the id is spelled.
  if (scope.ownUserId && requested && requested !== scope.ownUserId) {
    throw new ForbiddenError({ ctx, action: "read", resource: "commission", reason: "own", entity: { type: "app_user", id: requested } });
  }
  const when = await resolveMonth(deps, ctx, parsed.data.month);
  if (!when) return fail("commission.month_invalid");
  const branchIds = parsed.data.branchId ? [parsed.data.branchId.toLowerCase()] : scope.branchIds;

  const salesUserId = scope.ownUserId ?? requested;
  if (!scope.ownUserId && requested) {
    const [known] = await run<{ ok: number }>(
      tx,
      // A sales user of the tenant who works at one of the viewer's branches, or who has commission lines at
      // them (the team table lists by line branch). Both reads run under row-level security.
      sql`select 1 as ok from app_user u
           where u.tenant_id = ${ctx.tenantId}::uuid and u.id = ${requested}::uuid and u.role = 'sales'
             and (exists (select 1 from user_branch ub where ub.tenant_id = u.tenant_id and ub.user_id = u.id
                             and ub.branch_id = any(${uuidArray(scope.branchIds)}))
               or exists (select 1 from commission_line l where l.tenant_id = u.tenant_id and l.sales_user_id = u.id
                             and l.branch_id = any(${uuidArray(scope.branchIds)})))
           limit 1`,
    );
    if (!known) return fail("commission.sales_user_invalid");
  }
  const showRules = ctx.role !== "sales" || (await salesMaySeeRuleColumns(tx));
  const { from, toExclusive } = spanDateBounds(when.month, parsed.data.span);
  const who = salesUserId ? sql`and l.sales_user_id = ${salesUserId}::uuid` : sql``;

  const rows = await run<{
    id: string;
    earned_on: string;
    kind: CommissionKind;
    branch_id: string;
    enrolment_id: string;
    student_name: string | null;
    moved_away: boolean;
    course_name: string;
    receipt_number: string | null;
    base_vnd: string;
    amount_vnd: string;
    enrolment_kind: LineEnrolmentKind;
    percent_bp: number | null;
    fixed_vnd: string | null;
  }>(
    tx,
    sql`select l.id, l.earned_on::text as earned_on, l.kind, l.branch_id, l.enrolment_id, coalesce(s.full_name, f.full_name) as student_name, (s.id is null) as moved_away, c.name as course_name,
               rc.receipt_number, l.base_vnd, l.amount_vnd, l.enrolment_kind, l.percent_bp, l.fixed_vnd
          from commission_line l
          join enrolment e on e.tenant_id = l.tenant_id and e.id = l.enrolment_id
          join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
          left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
          left join student_former_branch f on f.tenant_id = l.tenant_id and f.branch_id = l.branch_id and f.student_id = e.student_id
          left join receipt rc on rc.tenant_id = l.tenant_id and rc.payment_id = l.payment_id
          left join commission_accrual_job j on j.tenant_id = l.tenant_id and j.id = l.accrual_job_id
         where l.tenant_id = ${ctx.tenantId}::uuid and l.branch_id = any(${uuidArray(branchIds)})
           and l.earned_on >= ${from}::date and l.earned_on < ${toExclusive}::date ${who}
         order by l.earned_on desc, l.created_at desc, j.seq desc nulls last, l.id`,
  );
  return ok({
    lines: rows.map((r) => ({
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
    })),
  });
}

// ---------------------------------------------------------------------------------------------

/**
 * Payments of the month that earned no commission because their enrolment has no salesperson, and are
 * not voided (defaults rows 165, 168). Informational. Sales, HR and teachers: 403.
 */
export async function listUnassignedPayments(deps: CommissionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ payments: UnassignedPayment[] }>> {
  const { tx } = deps;
  const branchRaw = (raw as { branchId?: unknown } | null | undefined)?.branchId;
  const allowed = unassignedBranchIds(ctx, typeof branchRaw === "string" ? branchRaw.toLowerCase() : null);
  const parsed = unassignedSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const when = await resolveMonth(deps, ctx, parsed.data.month);
  if (!when) return fail("commission.month_invalid");
  const { from, to } = monthUtcBounds(when.month, when.zone);

  const rows = await run<{
    payment_id: string;
    paid_at: Date | string;
    amount_vnd: string;
    branch_id: string;
    branch_name: string;
    enrolment_id: string;
    student_id: string;
    student_name: string | null;
    moved_away: boolean;
    course_name: string;
    receipt_number: string | null;
  }>(
    tx,
    sql`select p.id as payment_id, p.paid_at, p.amount_vnd, p.branch_id, b.name as branch_name, e.id as enrolment_id, e.student_id,
               coalesce(s.full_name, f.full_name) as student_name, (s.id is null) as moved_away, c.name as course_name, rc.receipt_number
          from commission_accrual_job j
          join payment p on p.tenant_id = j.tenant_id and p.id = j.payment_id and p.voided_at is null
          join branch b on b.tenant_id = p.tenant_id and b.id = p.branch_id
          join enrolment e on e.tenant_id = p.tenant_id and e.id = p.enrolment_id
          join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
          left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
          left join student_former_branch f on f.tenant_id = p.tenant_id and f.branch_id = p.branch_id and f.student_id = e.student_id
          left join receipt rc on rc.tenant_id = p.tenant_id and rc.payment_id = p.id
         where j.tenant_id = ${ctx.tenantId}::uuid and j.outcome = 'no_salesperson' and j.event = 'payment_recorded'
           and j.branch_id = any(${uuidArray(allowed)})
           and p.paid_at >= ${from}::timestamptz and p.paid_at < ${to}::timestamptz
         order by p.paid_at desc, j.seq desc`,
  );
  return ok({
    payments: rows.map((r) => ({
      paymentId: r.payment_id,
      paidAt: new Date(r.paid_at).toISOString(),
      amountVnd: vnd(r.amount_vnd),
      branchId: r.branch_id,
      branchName: r.branch_name,
      enrolmentId: r.enrolment_id,
      studentId: r.student_id,
      studentName: r.student_name ?? "",
      studentMovedAway: r.moved_away && !r.student_name,
      courseName: r.course_name,
      receiptNumber: r.receipt_number,
    })),
  });
}
