// Portal home summary (issue #176): the selected child's next session, newest lesson report,
// homework due this week, make-up credits and, only where allowed, the tuition balance.
//
// Runs as the anonymous actor of the center with the portal account id (ADR 0010), only through
// the readers the portal pages already use (no new SQL): app_portal_children, _student_sessions,
// _student_lessons and _student_lesson, _student_makeup_credits, and the payments rule
// app_portal_tuition_visible (migrations 0015, 0031, 0085, 0050, 0119). Another family's child or
// an unknown `?child=` is not_found (404). The balance is read through getPortalPayments, which
// answers null where the payments page itself would answer 404 (the same rule as the nav entry,
// defaults row 31), so a student account never gets a figure while the center hides payments.
//
// Fast on slow connections: one server render, no client data fetching; the independent readers
// run together, and the homework lookup (at most HOMEWORK_LESSONS small queries) runs in parallel.
import "server-only";
import type { Tx } from "@/db";
import { portalMakeupCredits } from "@/features/portal-attendance/service";
import { portalLessonExercises, portalRecentLessons, type PortalLessonItem } from "@/features/portal-lessons/service";
import { getPortalPayments } from "@/features/portal-payments/service";
import { portalChildren, portalStudentSessions, portalTimeZone } from "@/features/portal-timetable/service";
import { selectChild, showChildSwitcher, type PortalChild } from "@/features/portal-timetable/selection";
import type { PortalSessionView } from "@/features/portal-timetable/format";
import { todayIn } from "@/lib/format/date";
import {
  balanceSummary,
  creditSummary,
  HOMEWORK_LESSONS,
  homeworkDueThisWeek,
  NEXT_SESSION_LOOKAHEAD,
  nextSession,
  type BalanceSummary,
  type CreditSummary,
  type HomeworkDue,
} from "./format";

type Account = { portalAccountId: string; kind: "guardian" | "student" };

export type PortalHome =
  | { status: "not_found" }
  | {
      status: "ok";
      kind: "guardian" | "student";
      children: PortalChild[];
      showSwitcher: boolean;
      /** Null when the account sees no student right now. */
      child: PortalChild | null;
      nextSession: PortalSessionView | null;
      latestLesson: PortalLessonItem | null;
      homework: HomeworkDue[];
      credits: CreditSummary;
      /** Null: the account may not see payments for this child (no card, not even an empty one). */
      balance: BalanceSummary | null;
      /** Whether the balance card is shown at all (the same rule as the nav entry). */
      balanceVisible: boolean;
    };

export async function loadPortalHome(tx: Tx, account: Account, requested: string | string[] | undefined): Promise<PortalHome> {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  const base = { status: "ok" as const, kind: account.kind, children, showSwitcher: showChildSwitcher(account.kind, children) };
  const empty = { nextSession: null, latestLesson: null, homework: [], credits: { available: 0, soonestValidUntil: null }, balance: null, balanceVisible: false };
  if (selection.status === "none") return { ...base, child: null, ...empty };
  const { child } = selection;
  const timeZone = await portalTimeZone(tx);
  const today = todayIn(timeZone);
  const [sessions, lessons, credits, payments] = await Promise.all([
    portalStudentSessions(tx, account.portalAccountId, child.studentId, timeZone, NEXT_SESSION_LOOKAHEAD),
    portalRecentLessons(tx, account, child.studentId, timeZone, HOMEWORK_LESSONS),
    portalMakeupCredits(tx, account.portalAccountId, child.studentId, timeZone),
    getPortalPayments(tx, account, child.studentId),
  ]);
  const withHomework = lessons.filter((l) => l.exerciseCount > 0);
  const exercises = await Promise.all(withHomework.map((lesson) => portalLessonExercises(tx, account, child.studentId, lesson.sessionId)));
  return {
    ...base,
    child,
    nextSession: nextSession(sessions),
    latestLesson: lessons[0] ?? null,
    homework: homeworkDueThisWeek(withHomework.map((lesson, i) => ({ lesson, exercises: exercises[i] })), today),
    credits: creditSummary(credits),
    balance: payments ? balanceSummary(payments.enrolments) : null,
    balanceVisible: payments !== null,
  };
}
