// Portal home summary (issue #176): pure helpers shared by the service and the cards, unit-tested.
// Calendar dates are `YYYY-MM-DD` in the center's calendar; times come from the services already
// converted to the center's time zone. Money is whole VND.
import { addDays } from "@/features/classes/plan";
import type { PortalExercise } from "@/features/portal-lessons/format";
import type { PortalLessonItem } from "@/features/portal-lessons/service";
import type { PortalMakeupCredit } from "@/features/portal-attendance/format";
import type { PortalEnrolmentTuition } from "@/features/portal-payments/format";
import type { PortalSessionView } from "@/features/portal-timetable/format";

/** How many recent lessons the home looks through for homework (one query each, in parallel). */
export const HOMEWORK_LESSONS = 6;
/** Sessions fetched to find the next one that is not cancelled. */
export const NEXT_SESSION_LOOKAHEAD = 5;
/** "This week" = today and the six days after it (a rolling week, see defaults.md "Portal home"). */
export const WEEK_DAYS = 7;

/** The first upcoming session that has not been cancelled; null when there is none. */
export function nextSession(sessions: readonly PortalSessionView[]): PortalSessionView | null {
  return sessions.find((s) => !s.cancelled) ?? null;
}

export type HomeworkDue = {
  sessionId: string;
  className: string;
  title: string;
  /** `YYYY-MM-DD`. */
  dueDate: string;
  /** Days from today: 0 = due today. */
  inDays: number;
};

/** `YYYY-MM-DD` last day of "this week" for `today`. */
export function weekEnd(today: string): string {
  return addDays(today, WEEK_DAYS - 1);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Exercises due from `today` to the end of the week, soonest first (ties by title); past ones are not listed. */
export function homeworkDueThisWeek(
  lessons: readonly { lesson: Pick<PortalLessonItem, "sessionId" | "className">; exercises: readonly PortalExercise[] }[],
  today: string,
): HomeworkDue[] {
  const last = weekEnd(today);
  const out: HomeworkDue[] = [];
  for (const { lesson, exercises } of lessons) {
    for (const e of exercises) {
      if (e.dueDate < today || e.dueDate > last) continue;
      out.push({ sessionId: lesson.sessionId, className: lesson.className, title: e.title, dueDate: e.dueDate, inDays: daysBetween(today, e.dueDate) });
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, "vi"));
}

export type CreditSummary = {
  /** Credits not yet used or booked ("Chưa dùng"). */
  available: number;
  /** Earliest last day among the available credits; null when none has an end date. */
  soonestValidUntil: string | null;
};

export function creditSummary(credits: readonly PortalMakeupCredit[]): CreditSummary {
  const open = credits.filter((c) => c.status === "available");
  const dates = open.map((c) => c.validUntil).filter((d): d is string => Boolean(d)).sort();
  return { available: open.length, soonestValidUntil: dates[0] ?? null };
}

export type BalanceSummary = {
  /** Still to pay over all enrolments (never negative; paid-ahead enrolments do not offset others). */
  owedVnd: number;
  /** Paid ahead over all enrolments with a negative balance. */
  creditVnd: number;
  overdueVnd: number;
  /** The earliest instalment still to pay. */
  nextDue: { date: string; amountVnd: number } | null;
  /** No enrolment has an agreed price yet. */
  noPrice: boolean;
};

export function balanceSummary(enrolments: readonly PortalEnrolmentTuition[]): BalanceSummary | null {
  if (enrolments.length === 0) return null;
  let owed = 0;
  let credit = 0;
  let overdue = 0;
  let priced = 0;
  let nextDue: BalanceSummary["nextDue"] = null;
  for (const e of enrolments) {
    if (e.balanceVnd !== null) {
      priced += 1;
      if (e.balanceVnd > 0) owed += e.balanceVnd;
      else credit += -e.balanceVnd;
    }
    if (e.overdue) overdue += e.overdue.amountVnd;
    if (e.nextDue && (!nextDue || e.nextDue.date < nextDue.date)) nextDue = e.nextDue;
  }
  return { owedVnd: owed, creditVnd: credit, overdueVnd: overdue, nextDue, noPrice: priced === 0 };
}
