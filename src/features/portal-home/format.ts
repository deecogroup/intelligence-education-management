// Portal home summary (issue #176): pure helpers shared by the service and the cards, unit-tested.
// Calendar dates are `YYYY-MM-DD` in the center's calendar; times come from the services already
// converted to the center's time zone. Money is whole VND.
import { addDays } from "@/features/classes/plan";
import type { PortalMakeupCredit } from "@/features/portal-attendance/format";
import type { PortalEnrolmentTuition } from "@/features/portal-payments/format";
import type { PortalSessionView } from "@/features/portal-timetable/format";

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

/** A row of app_portal_student_homework (migration 0146), already limited to the week by the database. */
export type HomeworkRow = { exerciseId: string; classSessionId: string; className: string; title: string; dueDate: string };

/** The database rows as cards items; the order (soonest first) is the database's and is kept. */
export function homeworkDueFromRows(rows: readonly HomeworkRow[], today: string): HomeworkDue[] {
  return rows.map((r) => ({ sessionId: r.classSessionId, className: r.className, title: r.title, dueDate: r.dueDate, inDays: daysBetween(today, r.dueDate) }));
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
