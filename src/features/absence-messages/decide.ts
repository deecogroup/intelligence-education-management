// The next step of an absence conversation (ADR 0030 §4). Pure: our code decides, never the AI.
import { daysBetween, MAX_ABSENCE_DAYS } from "@/features/absences/schema";
import { ABSENCE_FIELDS, type AbsenceField } from "@/lib/ai/absence/types";
import { ABSENCE_MAX_FOLLOW_UPS, ABSENCE_REPLY_HOURS, type AbsenceCandidate, type AbsenceDraft, type NextStep } from "./types";

export type DecisionFacts = {
  candidates: readonly AbsenceCandidate[];
  followUpsAsked: number;
  /** Tenant setting `absence.max_follow_ups`. */
  maxFollowUps: number;
  /** The center's day `YYYY-MM-DD`. */
  today: string;
  /** Tenant setting `absence.portal_max_days_ahead`. */
  maxDaysAhead: number;
  now: Date;
};

const HOUR = 3_600_000;

/** A question waits until the next class of the child starts, or 24 hours, whichever is first (defaults row 480). */
function reviewDueAt(children: readonly AbsenceCandidate[], now: Date): Date {
  const next = children.flatMap((c) => c.sessionStarts).map((s) => s.getTime()).filter((t) => t > now.getTime());
  return new Date(Math.min(now.getTime() + ABSENCE_REPLY_HOURS * HOUR, ...next));
}

export function decideNextStep(draft: AbsenceDraft & { studentId?: string }, facts: DecisionFacts): NextStep {
  const { candidates, today, now } = facts;
  if (candidates.length === 0) return { kind: "review", reason: "no_child" };

  const child = candidates.find((c) => c.studentId === draft.studentId);
  const { fromDate, reason } = draft;
  const toDate = draft.toDate ?? fromDate;
  // A range the database refuses is no range: ask for the dates.
  const dated = !!fromDate && !!toDate && toDate >= fromDate && daysBetween(fromDate, toDate) < MAX_ABSENCE_DAYS;
  if (dated) {
    if (fromDate < today) return { kind: "review", reason: "in_past" };
    if (daysBetween(today, fromDate) > facts.maxDaysAhead) return { kind: "review", reason: "too_far_ahead" };
  }
  if (child && dated && reason) return { kind: "record", studentId: child.studentId, fromDate, toDate, reason };

  // A question needs consent for messages: of the child it is about, or of some child while that is unknown.
  const asking = child ? [child] : candidates;
  if (!asking.some((c) => c.messagesConsent)) return { kind: "review", reason: "no_consent" };
  if (facts.followUpsAsked >= Math.min(facts.maxFollowUps, ABSENCE_MAX_FOLLOW_UPS)) return { kind: "review", reason: "follow_ups_used" };

  const missing: Record<AbsenceField, boolean> = { student: !child, dates: !dated, reason: !reason };
  return { kind: "ask", fields: ABSENCE_FIELDS.filter((f) => missing[f]), reviewDueAt: reviewDueAt(asking, now) };
}
