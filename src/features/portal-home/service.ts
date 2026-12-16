// Portal home summary (issue #176): the selected child's next session, newest lesson report,
// homework due this week, make-up credits and, only where allowed, the tuition balance.
//
// Runs as the anonymous actor of the center with the portal account id (ADR 0010), only through
// the readers the portal pages already use (no SQL of its own): app_portal_children, _student_sessions,
// _student_lessons, _student_homework, _student_makeup_credits, and the payments rule
// app_portal_tuition_visible (migrations 0015, 0031, 0085, 0050, 0119). Another family's child or
// an unknown `?child=` is not_found (404). The balance is read through getPortalPayments, which
// answers null where the payments page itself would answer 404 (the same rule as the nav entry,
// defaults row 31), so a student account never gets a figure while the center hides payments.
//
// Fast on slow connections: one server render, no client data fetching; the independent readers
// run together, and the homework due this week is one query (app_portal_student_homework, 0146).
import "server-only";
import type { Tx } from "@/db";
import { portalMakeupCredits } from "@/features/portal-attendance/service";
import { portalHomeworkDue, portalRecentLessons, type PortalLessonItem } from "@/features/portal-lessons/service";
import { getPortalPayments } from "@/features/portal-payments/service";
import { portalChildren, portalStudentSessions, portalTimeZone } from "@/features/portal-timetable/service";
import { selectChild, showChildSwitcher, type PortalChild } from "@/features/portal-timetable/selection";
import type { PortalSessionView } from "@/features/portal-timetable/format";
import { todayIn } from "@/lib/format/date";
import {
  balanceSummary,
  creditSummary,
  homeworkDueFromRows,
  NEXT_SESSION_LOOKAHEAD,
  nextSession,
  weekEnd,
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
  const [sessions, lessons, homework, credits, payments] = await Promise.all([
    portalStudentSessions(tx, account.portalAccountId, child.studentId, timeZone, NEXT_SESSION_LOOKAHEAD),
    portalRecentLessons(tx, account, child.studentId, timeZone, 1),
    portalHomeworkDue(tx, account, child.studentId, today, weekEnd(today)),
    portalMakeupCredits(tx, account.portalAccountId, child.studentId, timeZone),
    getPortalPayments(tx, account, child.studentId),
  ]);
  return {
    ...base,
    child,
    nextSession: nextSession(sessions),
    latestLesson: lessons[0] ?? null,
    homework: homeworkDueFromRows(homework, today),
    credits: creditSummary(credits),
    balance: payments ? balanceSummary(payments.enrolments) : null,
    balanceVisible: payments !== null,
  };
}
