import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { getTenantSetting } from "@/lib/settings/read";
import { pausesForMoneyRules } from "./pause-model";
import { getVndRoundingRule, type VndRoundingRule } from "@/lib/money/round";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import {
  computeEarnedTuitionLine,
  dayNumber,
  keepEarnedTuitionLine,
  sumEarnedTuition,
  type EarnedTuitionEndReason,
  type EarnedTuitionInput,
  type EarnedTuitionLine,
  type EarnedTuitionTotals,
} from "./earned-tuition-model";

// Earned tuition for a month (issue #124, migration 0052; architecture.md "Migrated: earned
// tuition"). app_earned_tuition_inputs() gathers the inputs as of the day before the month and its
// last day (owner, branch manager and accountant of the branch only: the real control); the rule is
// the pure earned-tuition-model. Callers ran requireStaff() and pass withTenant()'s transaction.

/** Constraint names on the function's errors (err.cause.constraint_name). */
export const EARNED_TUITION_DB_ERRORS = {
  /** 42501: not owner, branch manager or accountant (403). */
  role: "earned_tuition_role",
  /** 22023: bad dates or branch list; a programming error after validation. */
  filter: "earned_tuition_filter",
} as const;

export const earnedTuitionQuerySchema = z.object({
  branchIds: z.array(z.uuid()).max(1000),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});
export type EarnedTuitionQuery = z.input<typeof earnedTuitionQuerySchema>;

export type EarnedTuitionReport = {
  month: string;
  from: string;
  to: string;
  rounding: VndRoundingRule;
  lines: EarnedTuitionLine[];
  totals: EarnedTuitionTotals;
  byBranch: Record<string, EarnedTuitionTotals>;
};

type InputRow = {
  enrolment_id: string;
  branch_id: string;
  student_id: string;
  course_id: string;
  enrolment_status: EarnedTuitionInput["enrolmentStatus"];
  billing_unit: EarnedTuitionInput["billingUnit"];
  start_date: string;
  agreed_price_vnd: string | null;
  sessions_purchased: number | null;
  period_days: number | null;
  pauses: { startsOn: string; endsOn: string }[];
  end_on: string | null;
  end_reason: EarnedTuitionEndReason | null;
  attended_open: number;
  attended_close: number;
  expired_credits_open: number;
  expired_credits_close: number;
  paid_open_vnd: string;
  paid_close_vnd: string;
  released_open_vnd: string;
  released_close_vnd: string;
};

const iso = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** Earned and received-not-earned tuition per enrolment for one month of the given branches. */
export async function getEarnedTuition(
  tx: Tx,
  ctx: StaffContext,
  q: EarnedTuitionQuery,
): Promise<EarnedTuitionReport> {
  const query = earnedTuitionQuerySchema.parse(q);
  // Role check first, so an empty branch list does not turn a refusal into an empty report.
  authorize(ctx, "read", "finance_reports");
  for (const branchId of query.branchIds)
    authorize(ctx, "read", "finance_reports", branchId);

  const [year, mon] = query.month.split("-").map(Number);
  const from = `${query.month}-01`;
  const to = iso(Date.UTC(year, mon, 1) / 86_400_000 - 1);
  const rounding = await getVndRoundingRule(tx);
  const empty = {
    month: query.month,
    from,
    to,
    rounding,
    lines: [],
    totals: sumEarnedTuition([]),
    byBranch: {},
  };
  if (query.branchIds.length === 0) return empty;

  const list = sql.join(
    query.branchIds.map((b) => sql`${b}`),
    sql`, `,
  );
  const rows = (await tx.execute(
    sql`select enrolment_id, branch_id, student_id, course_id, enrolment_status, billing_unit,
               start_date::text as start_date, agreed_price_vnd, sessions_purchased, period_days, pauses,
               end_on::text as end_on, end_reason, attended_open, attended_close, expired_credits_open,
               expired_credits_close, paid_open_vnd, paid_close_vnd, released_open_vnd, released_close_vnd
          from app_earned_tuition_inputs(array[${list}]::uuid[], ${from}::date, ${to}::date)`,
  )) as unknown as InputRow[];

  // Defaults row 137: with `pauses.extend_month_courses` off, paused days of a month course count as used.
  const extendMonthCourses = await getTenantSetting(tx, "pauses.extend_month_courses");
  const openDay = iso(dayNumber(from) - 1);
  const lines: EarnedTuitionLine[] = [];
  for (const r of rows) {
    const line = computeEarnedTuitionLine(
      {
        enrolmentId: r.enrolment_id,
        branchId: r.branch_id,
        studentId: r.student_id,
        courseId: r.course_id,
        enrolmentStatus: r.enrolment_status,
        billingUnit: r.billing_unit,
        startDate: r.start_date,
        agreedPriceVnd:
          r.agreed_price_vnd === null ? null : Number(r.agreed_price_vnd),
        sessionsPurchased: r.sessions_purchased,
        periodDays: r.period_days,
        pauses: pausesForMoneyRules(r.billing_unit, r.pauses ?? [], extendMonthCourses),
        endOn: r.end_on,
        endReason: r.end_reason,
        open: {
          asOf: openDay,
          attended: r.attended_open,
          expiredCredits: r.expired_credits_open,
          paidVnd: Number(r.paid_open_vnd),
          releasedVnd: Number(r.released_open_vnd),
        },
        close: {
          asOf: to,
          attended: r.attended_close,
          expiredCredits: r.expired_credits_close,
          paidVnd: Number(r.paid_close_vnd),
          releasedVnd: Number(r.released_close_vnd),
        },
      },
      rounding,
    );
    if (keepEarnedTuitionLine(line, from)) lines.push(line);
  }

  const byBranch: Record<string, EarnedTuitionTotals> = {};
  for (const id of new Set(lines.map((l) => l.branchId)))
    byBranch[id] = sumEarnedTuition(lines.filter((l) => l.branchId === id));
  return {
    month: query.month,
    from,
    to,
    rounding,
    lines,
    totals: sumEarnedTuition(lines),
    byBranch,
  };
}
