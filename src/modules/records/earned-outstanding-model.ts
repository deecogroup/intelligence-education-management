import {
  sumEarnedTuition,
  type EarnedTuitionLine,
  type EarnedTuitionTotals,
} from "./earned-tuition-model";
import {
  ageBucketOf,
  OVERDUE_AGE_BUCKETS,
  type OverdueAgeBucket,
} from "./overdue-params";

// "Earned and outstanding" finance report (issue #168), pure. It restates no money rule: the lines
// come from the earned-tuition rule (#124) and the overdue figures from the database's overdue
// rule (#118); this file only groups and adds them up.
//
// Definitions (docs/specs/02-customers-courses-tuition.md "Finance reports"):
// - earned (Doanh thu đã ghi nhận): earned in the month and earned to the month end;
// - received-not-earned (Học phí thu trước): paid to the month end minus earned to the month end,
//   per enrolment and never below 0 (EarnedTuitionLine.receivedNotEarnedVnd);
// - outstanding (Công nợ): earned to the month end minus paid to the month end, per enrolment and
//   never below 0 (EarnedTuitionLine.earnedNotPaidVnd): tuition whose service is delivered but not
//   yet paid. Per enrolment, so one family's prepayment never hides another's debt.

export type EarnedOutstandingGroup = {
  branchId: string;
  courseId: string;
  lineCount: number;
  noPriceCount: number;
  earnedInPeriodVnd: number;
  earnedToDateVnd: number;
  paidVnd: number;
  receivedNotEarnedVnd: number;
  outstandingVnd: number;
};

const toGroup = (
  branchId: string,
  courseId: string,
  t: EarnedTuitionTotals,
): EarnedOutstandingGroup => ({
  branchId,
  courseId,
  lineCount: t.lineCount,
  noPriceCount: t.noPriceCount,
  earnedInPeriodVnd: t.earnedInPeriodVnd,
  earnedToDateVnd: t.earnedToDateVnd,
  paidVnd: t.paidVnd,
  receivedNotEarnedVnd: t.receivedNotEarnedVnd,
  outstandingVnd: t.earnedNotPaidVnd,
});

/** One group per branch and course (ids ascending; the caller sorts by name), and the grand total. */
export function groupEarnedOutstanding(lines: readonly EarnedTuitionLine[]): {
  groups: EarnedOutstandingGroup[];
  total: EarnedOutstandingGroup;
} {
  const byKey = new Map<string, EarnedTuitionLine[]>();
  for (const l of lines) {
    const key = `${l.branchId}|${l.courseId}`;
    const list = byKey.get(key);
    if (list) list.push(l);
    else byKey.set(key, [l]);
  }
  const groups = [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, ls]) => toGroup(ls[0].branchId, ls[0].courseId, sumEarnedTuition(ls)));
  return { groups, total: toGroup("", "", sumEarnedTuition(lines)) };
}

/** One enrolment's overdue figures as of today (app_tuition_overdue_rows). */
export type OverdueFigure = {
  enrolmentId: string;
  studentId: string;
  branchId: string;
  overdueVnd: number;
  /** Days since the oldest unpaid due date (not since the end of the grace period). */
  daysOverdue: number;
};

export type OverdueAgeRow = {
  bucket: OverdueAgeBucket;
  amountVnd: number;
  enrolmentCount: number;
  /** Distinct students with an enrolment in this bucket. */
  studentCount: number;
};

export type OverdueByAge = {
  buckets: OverdueAgeRow[];
  total: { amountVnd: number; enrolmentCount: number; studentCount: number };
};

/**
 * Overdue amounts and counts per age bucket (0-7, 8-30, more than 30 days; the list's own
 * ageBucketOf). An enrolment is in the bucket of its oldest unpaid due date. A student with
 * enrolments in two buckets counts once in each; the total counts every student once.
 */
export function overdueByAge(figures: readonly OverdueFigure[]): OverdueByAge {
  const students = new Map<OverdueAgeBucket, Set<string>>(
    OVERDUE_AGE_BUCKETS.map((b) => [b, new Set<string>()]),
  );
  const rows = new Map<OverdueAgeBucket, OverdueAgeRow>(
    OVERDUE_AGE_BUCKETS.map((b) => [
      b,
      { bucket: b, amountVnd: 0, enrolmentCount: 0, studentCount: 0 },
    ]),
  );
  const all = new Set<string>();
  let amount = 0;
  for (const f of figures) {
    const b = ageBucketOf(f.daysOverdue);
    const row = rows.get(b)!;
    row.amountVnd += f.overdueVnd;
    row.enrolmentCount += 1;
    students.get(b)!.add(f.studentId);
    all.add(f.studentId);
    amount += f.overdueVnd;
  }
  const buckets = OVERDUE_AGE_BUCKETS.map((b) => ({
    ...rows.get(b)!,
    studentCount: students.get(b)!.size,
  }));
  return {
    buckets,
    total: {
      amountVnd: amount,
      enrolmentCount: figures.length,
      studentCount: all.size,
    },
  };
}
