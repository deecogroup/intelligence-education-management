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
// Several month ends (a trend, #323): getEarnedTuitionMonths(), one call to
// app_earned_tuition_inputs_months (migration 0103) for the whole range, never one per month.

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
  authorizeEarnedTuition(ctx, query.branchIds);
  const { from, to } = monthBounds(query.month);
  const rounding = await getVndRoundingRule(tx);
  if (query.branchIds.length === 0) return toReport(query.month, rounding, [], false);

  const rows = (await tx.execute(
    sql`select ${INPUT_COLUMNS}
          from app_earned_tuition_inputs(${branchArray(query.branchIds)}, ${from}::date, ${to}::date)`,
  )) as unknown as InputRow[];
  // Defaults row 137: with `pauses.extend_month_courses` off, paused days of a month course count as used.
  const extendMonthCourses = await getTenantSetting(tx, "pauses.extend_month_courses");
  return toReport(query.month, rounding, rows, extendMonthCourses);
}

/** Most month ends one call may cover (the database refuses more: 0103 earned_tuition_filter). */
export const EARNED_TUITION_MAX_MONTHS = 24;

export const earnedTuitionMonthsQuerySchema = z.object({
  branchIds: z.array(z.uuid()).max(1000),
  /** The last month of the range (the chosen month end). */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  /** How many months, ending with `month` (default six, reports.md §10). */
  months: z.number().int().min(1).max(EARNED_TUITION_MAX_MONTHS).default(6),
});
export type EarnedTuitionMonthsQuery = z.input<typeof earnedTuitionMonthsQuerySchema>;

/**
 * Earned tuition for each of the `months` months ending with `month`, oldest first, in ONE
 * database query (app_earned_tuition_inputs_months, migration 0103; issue #323, reports.md §10).
 * Element i equals getEarnedTuition() for that month (same rule, rounding and setting; the DB
 * tests compare them). The last element is the chosen month: use it for the detail, cards and
 * breakdowns instead of a second getEarnedTuition() call. Same authorization as getEarnedTuition.
 */
export async function getEarnedTuitionMonths(
  tx: Tx,
  ctx: StaffContext,
  q: EarnedTuitionMonthsQuery,
): Promise<EarnedTuitionReport[]> {
  const query = earnedTuitionMonthsQuerySchema.parse(q);
  authorizeEarnedTuition(ctx, query.branchIds);
  const [year, mon] = query.month.split("-").map(Number);
  const monthList = Array.from({ length: query.months }, (_, i) => {
    const d = new Date(Date.UTC(year, mon - 1 - (query.months - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
  const rounding = await getVndRoundingRule(tx);
  if (query.branchIds.length === 0) return monthList.map((m) => toReport(m, rounding, [], false));

  const rows = (await tx.execute(
    sql`select month_from::text as month_from, ${INPUT_COLUMNS}
          from app_earned_tuition_inputs_months(${branchArray(query.branchIds)}, ${`${monthList[0]}-01`}::date,
                                                ${`${query.month}-01`}::date)`,
  )) as unknown as (InputRow & { month_from: string })[];
  const extendMonthCourses = await getTenantSetting(tx, "pauses.extend_month_courses");
  const byMonth = new Map<string, InputRow[]>(monthList.map((m) => [m, []]));
  for (const r of rows) byMonth.get(r.month_from.slice(0, 7))!.push(r);
  return monthList.map((m) => toReport(m, rounding, byMonth.get(m)!, extendMonthCourses));
}

// Role check first, so an empty branch list does not turn a refusal into an empty report.
function authorizeEarnedTuition(ctx: StaffContext, branchIds: string[]): void {
  authorize(ctx, "read", "finance_reports");
  for (const branchId of branchIds) authorize(ctx, "read", "finance_reports", branchId);
}

function monthBounds(month: string): { from: string; to: string } {
  const [year, mon] = month.split("-").map(Number);
  return { from: `${month}-01`, to: iso(Date.UTC(year, mon, 1) / 86_400_000 - 1) };
}

const branchArray = (branchIds: string[]) =>
  sql`array[${sql.join(
    branchIds.map((b) => sql`${b}`),
    sql`, `,
  )}]::uuid[]`;

const INPUT_COLUMNS = sql.raw(
  `enrolment_id, branch_id, student_id, course_id, enrolment_status, billing_unit,
   start_date::text as start_date, agreed_price_vnd, sessions_purchased, period_days, pauses,
   end_on::text as end_on, end_reason, attended_open, attended_close, expired_credits_open,
   expired_credits_close, paid_open_vnd, paid_close_vnd, released_open_vnd, released_close_vnd`,
);

/** The pure rule over one month's input rows (shared by the single- and multi-month reads). */
function toReport(
  month: string,
  rounding: VndRoundingRule,
  rows: InputRow[],
  extendMonthCourses: boolean,
): EarnedTuitionReport {
  const { from, to } = monthBounds(month);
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
  return { month, from, to, rounding, lines, totals: sumEarnedTuition(lines), byBranch };
}
