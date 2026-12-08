import type { BillingUnit, EnrolmentStatus } from "@/db";
import { roundVnd, type VndRoundingRule } from "@/lib/money/round";

// The earned-tuition rule, pure (issue #124; defaults rows 8, 29, 33, 117 and 127; architecture.md
// "Migrated: earned tuition"). The database returns the inputs as of two dates, this file decides.
// Every amount is whole VND; the product price x used is bigint (see roundVnd).

export type EarnedTuitionEndReason = "refund" | "transfer";

/** Cumulative figures as of the end of `asOf` (a `YYYY-MM-DD` tenant calendar date). */
export type EarnedTuitionAsOf = {
  asOf: string;
  attended: number;
  expiredCredits: number;
  paidVnd: number;
  releasedVnd: number;
};

export type EarnedTuitionInput = {
  enrolmentId: string;
  branchId: string;
  studentId: string;
  courseId: string;
  enrolmentStatus: EnrolmentStatus;
  billingUnit: BillingUnit;
  startDate: string;
  /** Current agreed price; null = no price. */
  agreedPriceVnd: number | null;
  sessionsPurchased: number | null;
  periodDays: number | null;
  /** Active pauses, both days included. */
  pauses: { startsOn: string; endsOn: string }[];
  /** First day nothing more is earned. */
  endOn: string | null;
  endReason: EarnedTuitionEndReason | null;
  open: EarnedTuitionAsOf;
  close: EarnedTuitionAsOf;
};

export type EarnedTuitionLine = {
  enrolmentId: string;
  branchId: string;
  studentId: string;
  courseId: string;
  enrolmentStatus: EnrolmentStatus;
  billingUnit: BillingUnit;
  startDate: string;
  endOn: string | null;
  endReason: EarnedTuitionEndReason | null;
  noPrice: boolean;
  agreedPriceVnd: number | null;
  sessionsPurchased: number | null;
  /** Sessions used at close, capped at sessionsPurchased (courses sold by sessions), else null. */
  sessionsUsed: number | null;
  /** Earned from the start to the end of the period; null without a price. */
  earnedToDateVnd: number | null;
  /** close - open; negative only when a release in the period lowered the cap (a reversal). */
  earnedInPeriodVnd: number | null;
  paidVnd: number;
  /** max(0, paid - earned to date); null without a price. */
  receivedNotEarnedVnd: number | null;
  /** max(0, earned to date - paid); null without a price. */
  earnedNotPaidVnd: number | null;
};

export type EarnedTuitionTotals = {
  lineCount: number;
  /** Lines without a price: counted here, left out of every amount. */
  noPriceCount: number;
  earnedInPeriodVnd: number;
  earnedToDateVnd: number;
  paidVnd: number;
  receivedNotEarnedVnd: number;
  earnedNotPaidVnd: number;
};

const DAY_MS = 86_400_000;
/** Whole days since 1970-01-01 of a `YYYY-MM-DD` date. */
export function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** Days from startDate to `last` (both included) that fall in no pause. */
export function accruedDays(
  startDate: string,
  last: number,
  pauses: EarnedTuitionInput["pauses"],
): number {
  const start = dayNumber(startDate);
  if (last < start) return 0;
  const spans = pauses
    .map(
      (p) =>
        [
          Math.max(dayNumber(p.startsOn), start),
          Math.min(dayNumber(p.endsOn), last),
        ] as const,
    )
    .filter(([a, b]) => a <= b)
    .sort((x, y) => x[0] - y[0]);
  let paused = 0;
  let reach = start - 1;
  for (const [a, b] of spans) {
    const from = Math.max(a, reach + 1);
    if (b >= from) paused += b - from + 1;
    reach = Math.max(reach, b);
  }
  return last - start + 1 - paused;
}

/**
 * Tuition earned from the enrolment's start to the end of `at.asOf`, or null without a price.
 * Sessions: min(attended + expired credits, purchased) x price / purchased. Months: unpaused days up
 * to min(asOf, endOn - 1) capped at periodDays, x price / periodDays. The last session or day earns
 * exactly the price (no rounding); the result never exceeds what is still owed after releases.
 * A course without a known size (no sessions purchased / period) earns nothing.
 */
export function earnedToDate(
  input: EarnedTuitionInput,
  at: EarnedTuitionAsOf,
  rule: VndRoundingRule,
): number | null {
  const price = input.agreedPriceVnd;
  if (price === null) return null;
  if (dayNumber(at.asOf) < dayNumber(input.startDate)) return 0;
  const due = Math.max(price - at.releasedVnd, 0);

  let used: number;
  let total: number | null;
  if (input.billingUnit === "sessions") {
    total = input.sessionsPurchased;
    used = Math.min(at.attended + at.expiredCredits, total ?? 0);
  } else {
    total = input.periodDays;
    const last = Math.min(
      dayNumber(at.asOf),
      input.endOn === null ? Infinity : dayNumber(input.endOn) - 1,
    );
    used = Math.min(
      accruedDays(input.startDate, last, input.pauses),
      total ?? 0,
    );
  }
  if (total === null || total <= 0 || used <= 0) return 0;
  const raw =
    used === total
      ? price
      : roundVnd(BigInt(price) * BigInt(used), BigInt(total), rule);
  return Math.min(raw, due);
}

export function computeEarnedTuitionLine(
  input: EarnedTuitionInput,
  rule: VndRoundingRule,
): EarnedTuitionLine {
  const noPrice = input.agreedPriceVnd === null;
  const toDate = earnedToDate(input, input.close, rule);
  const atOpen = earnedToDate(input, input.open, rule);
  const paid = input.close.paidVnd;
  return {
    enrolmentId: input.enrolmentId,
    branchId: input.branchId,
    studentId: input.studentId,
    courseId: input.courseId,
    enrolmentStatus: input.enrolmentStatus,
    billingUnit: input.billingUnit,
    startDate: input.startDate,
    endOn: input.endOn,
    endReason: input.endReason,
    noPrice,
    agreedPriceVnd: input.agreedPriceVnd,
    sessionsPurchased: input.sessionsPurchased,
    sessionsUsed:
      input.billingUnit === "sessions" && input.sessionsPurchased !== null
        ? Math.min(
            input.close.attended + input.close.expiredCredits,
            input.sessionsPurchased,
          )
        : null,
    earnedToDateVnd: toDate,
    earnedInPeriodVnd:
      toDate === null || atOpen === null ? null : toDate - atOpen,
    paidVnd: paid,
    receivedNotEarnedVnd: toDate === null ? null : Math.max(0, paid - toDate),
    earnedNotPaidVnd: toDate === null ? null : Math.max(0, toDate - paid),
  };
}

/** Plain sums of the lines (no re-rounding); priced lines only for the amounts. */
export function sumEarnedTuition(
  lines: readonly EarnedTuitionLine[],
): EarnedTuitionTotals {
  const t: EarnedTuitionTotals = {
    lineCount: lines.length,
    noPriceCount: 0,
    earnedInPeriodVnd: 0,
    earnedToDateVnd: 0,
    paidVnd: 0,
    receivedNotEarnedVnd: 0,
    earnedNotPaidVnd: 0,
  };
  for (const l of lines) {
    if (l.noPrice) {
      t.noPriceCount += 1;
      continue;
    }
    t.earnedInPeriodVnd += l.earnedInPeriodVnd ?? 0;
    t.earnedToDateVnd += l.earnedToDateVnd ?? 0;
    t.paidVnd += l.paidVnd;
    t.receivedNotEarnedVnd += l.receivedNotEarnedVnd ?? 0;
    t.earnedNotPaidVnd += l.earnedNotPaidVnd ?? 0;
  }
  return t;
}

/**
 * Whether a line belongs in the report. The totals are sums of the kept lines, so every line with a
 * non-zero figure in any total is kept (earned in the period, earned or paid to date, received-not-
 * earned, earned-not-paid); otherwise a fully earned, unpaid enrolment would vanish from
 * earned-not-paid in a quiet month. A no-price enrolment is kept while it is active in the month.
 */
export function keepEarnedTuitionLine(
  line: EarnedTuitionLine,
  monthStart: string,
): boolean {
  const activeInMonth =
    line.enrolmentStatus === "active" &&
    (line.endOn === null || dayNumber(line.endOn) > dayNumber(monthStart));
  if (line.noPrice) return activeInMonth;
  return (
    (line.earnedInPeriodVnd ?? 0) !== 0 ||
    (line.earnedToDateVnd ?? 0) !== 0 ||
    line.paidVnd !== 0 ||
    (line.receivedNotEarnedVnd ?? 0) > 0 ||
    (line.earnedNotPaidVnd ?? 0) > 0
  );
}
