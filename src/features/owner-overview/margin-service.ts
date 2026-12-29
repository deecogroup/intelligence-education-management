import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { course, type Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize, can, ForbiddenError } from "@/lib/permissions/map";
import { getPayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import { getReferralRewardMonths } from "@/features/referrals/reward-months";
import { getDiscountMonths, getEarnedTuitionMonths } from "@/modules/records";
import { moneyMonths, OVERVIEW_TREND_MONTHS } from "./money-params";
import type {
  CourseCostRow,
  MarginFlows,
  MessageCostRow,
} from "./margin-model";

// Known costs and teaching margin (issue #159; ADR 0024). No SQL of its own beyond the two cost functions of
// migration 0177 and the setting reader: everything else is read through the slices' functions, which
// authorize and read as the caller under row security. Who: the owner, and a branch manager or accountant
// named by the tenant setting reports.teaching_margin_roles (nobody by default); the database checks the
// same rule (42501 teaching_margin_role).
export { OVERVIEW_TREND_MONTHS };

type Q = { branchIds: string[]; month: string };

/** The permission and, for a branch manager or accountant, the tenant setting. The role only; branches are checked by the reads. */
export async function teachingMarginAccess(
  tx: Tx,
  ctx: StaffContext,
): Promise<boolean> {
  if (!can(ctx, "read", "teaching_margin")) return false;
  if (ctx.role === "owner") return true;
  const [row] = (await tx.execute(
    sql`select app_teaching_margin_roles() as roles`,
  )) as unknown as { roles: string[] | null }[];
  return (row?.roles ?? []).includes(ctx.role ?? "");
}

const forbidden = (ctx: StaffContext, branchId: string | null = null) =>
  new ForbiddenError({
    ctx,
    action: "read",
    resource: "teaching_margin",
    branchId,
    reason: "role",
  });

const pgCode = (e: unknown): { code?: string; constraint?: string } => {
  const err = e as {
    code?: string;
    constraint_name?: string;
    cause?: { code?: string; constraint_name?: string };
  };
  const c = err.cause ?? err;
  return { code: c.code, constraint: c.constraint_name };
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/**
 * All the flows of the costs page for month-12..month: earned tuition (13 month ends), approved and draft pay and
 * commission, message costs, discounts, referral rewards and the chosen month's course split. Authorizes first
 * (role, each branch, then the setting), then reads one after the other, so a caller in one snapshot gets figures
 * that agree. A role the setting leaves out is refused before any figure is read.
 */
export async function getOverviewMargin(
  tx: Tx,
  ctx: StaffContext,
  q: Q,
): Promise<MarginFlows> {
  authorize(ctx, "read", "teaching_margin");
  for (const id of q.branchIds) authorize(ctx, "read", "teaching_margin", id);
  if (!(await teachingMarginAccess(tx, ctx))) throw forbidden(ctx);

  const months = moneyMonths(q.month);
  const range = { branchIds: q.branchIds, from: months[0], to: q.month };
  try {
    const earned = await getEarnedTuitionMonths(tx, ctx, {
      branchIds: q.branchIds,
      month: q.month,
      months: OVERVIEW_TREND_MONTHS + 1,
    });
    const payCommission = await getPayCommissionReport(tx, ctx, range);
    let messages: MessageCostRow[] = [];
    let courseCosts: CourseCostRow[] = [];
    if (q.branchIds.length > 0) {
      const arr = uuidArray(q.branchIds);
      const msg = (await tx.execute(
        sql`select branch_id, course_id, to_char(month, 'YYYY-MM') as month, cost_vnd::text as cost, message_count, zero_cost_count
              from app_message_cost_months(${arr}, ${`${range.from}-01`}::date, ${`${q.month}-01`}::date)`,
      )) as unknown as {
        branch_id: string;
        course_id: string | null;
        month: string;
        cost: string;
        message_count: number;
        zero_cost_count: number;
      }[];
      messages = msg.map((r) => ({
        branchId: r.branch_id,
        courseId: r.course_id,
        month: r.month,
        costVnd: Number(r.cost),
        messageCount: r.message_count,
        zeroCostCount: r.zero_cost_count,
      }));
    }
    const discounts = await getDiscountMonths(tx, ctx, range);
    const rewards = await getReferralRewardMonths(tx, ctx, range);
    if (q.branchIds.length > 0) {
      const costs = (await tx.execute(
        sql`select branch_id, course_id, to_char(month, 'YYYY-MM') as month, pay_approved_vnd::text as pa, pay_draft_vnd::text as pd,
                   commission_approved_vnd::text as ca, commission_draft_vnd::text as cd, commission_unfiled_vnd::text as cu
              from app_teaching_cost_months(${uuidArray(q.branchIds)}, ${`${q.month}-01`}::date, ${`${q.month}-01`}::date)`,
      )) as unknown as {
        branch_id: string;
        course_id: string | null;
        month: string;
        pa: string;
        pd: string;
        ca: string;
        cd: string;
        cu: string;
      }[];
      courseCosts = costs.map((r) => ({
        branchId: r.branch_id,
        courseId: r.course_id,
        month: r.month,
        payApprovedVnd: Number(r.pa),
        payDraftVnd: Number(r.pd),
        commissionApprovedVnd: Number(r.ca),
        commissionDraftVnd: Number(r.cd),
        commissionUnfiledVnd: Number(r.cu),
      }));
    }
    return { earned, payCommission, messages, discounts, rewards, courseCosts };
  } catch (e) {
    const { code, constraint } = pgCode(e);
    if (code === "42501" && constraint === "teaching_margin_role")
      throw forbidden(ctx);
    throw e;
  }
}

/** Names of the courses that appear in the flows (earned lines of the chosen month, cost and message rows), by id. */
export async function getMarginCourseNames(
  tx: Tx,
  flows: MarginFlows,
  month: string,
): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const e of flows.earned)
    if (e.month === month) for (const l of e.lines) ids.add(l.courseId);
  for (const c of flows.courseCosts) if (c.courseId) ids.add(c.courseId);
  for (const m of flows.messages) if (m.courseId) ids.add(m.courseId);
  if (ids.size === 0) return new Map();
  const rows = await tx
    .select({ id: course.id, name: course.name })
    .from(course)
    .where(inArray(course.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.name]));
}
