// Contract of absence reports read from parents' Zalo messages (issue #136, ADR 0030). The build list is in
// architecture.md "Migrated: absence conversations". Pure, no "server-only": the worker imports it.
import type { AbsenceReviewReason, Tx } from "@/db";
import type { AbsenceAiProvider, AbsenceField } from "@/lib/ai/absence/types";
import type { ReasonChoice } from "@/features/portal-absence/schema";
import type { InboundJobSender, JobSender } from "@/lib/messaging/queue/jobs";

/** Questions a conversation may have at most, whatever the center's setting (AC3). */
export const ABSENCE_MAX_FOLLOW_UPS = 2;
/** Messages written within this many seconds are read together: parents send one thought in several messages. */
export const ABSENCE_GATHER_SECONDS = 10;
/** An unanswered question goes to staff after this many hours, or when the next class starts if that is sooner. */
export const ABSENCE_REPLY_HOURS = 24;
/** An answer is exempt from quiet hours while the parent's last message is at most this old. */
export const REPLY_FRESH_MINUTES = 60;
/** AI calls per parent in 24 hours; further text goes to staff. */
export const ABSENCE_AI_MAX_PER_DAY = 20;

/** `absence_conversation.extracted`: only fields that are certain. The child is the `student_id` column. */
export type AbsenceDraft = {
  fromDate?: string;
  toDate?: string;
  reason?: ReasonChoice;
  /** What the last question asked. */
  asked?: AbsenceField[];
};

/** One row of app_absence_candidates(guardian, days). */
export type AbsenceCandidate = {
  studentId: string;
  branchId: string;
  fullName: string;
  messagesConsent: boolean;
  dataUseConsent: boolean;
  /** From today, sessions already begun included, in order. */
  sessionStarts: Date[];
};

/** The row of app_absence_conversation_record(). */
export type AbsenceRecordRow = {
  outcome:
    | "recorded"
    | "already_recorded"
    | "not_open"
    | "not_found"
    | "invalid_range"
    | "in_past"
    | "session_marked"
    | "session_started"
    | "no_sessions";
  absence_report_id: string | null;
  branch_id: string | null;
  class_session_ids: string[];
  message_id: string | null;
};

/** What to do with a draft (pure: `decideNextStep`, decide.ts). */
export type NextStep =
  | { kind: "record"; studentId: string; fromDate: string; toDate: string; reason: ReasonChoice }
  | { kind: "ask"; fields: AbsenceField[]; reviewDueAt: Date }
  | { kind: "review"; reason: AbsenceReviewReason };

export type ProcessOutcome =
  | "nothing_to_do"
  | "tenant_inactive"
  | "recorded"
  | "asked"
  | "review"
  /** Not an absence, or no AI: the messages went to staff without a conversation (AC6). */
  | "to_staff";

export type ProcessDeps = {
  /** null: no provider configured (production today); free text goes to staff unread. */
  ai: AbsenceAiProvider | null;
  jobs: JobSender & InboundJobSender;
  now?: () => Date;
  /** Tests only. */
  db?: Parameters<typeof import("@/db").withSystemActor>[2];
};

/** Job `inbound.process`: every `received` message of one parent, oldest first. The AI call is outside any transaction. */
export type ProcessInboundMessages = (job: { tenantId: string; guardianId: string }, deps: ProcessDeps) => Promise<ProcessOutcome>;

/** Job `absence.sweep`, per center: lost jobs are sent again, unanswered questions go to staff. */
export type SweepAbsenceConversations = (
  tenantId: string,
  deps: Pick<ProcessDeps, "jobs" | "now" | "db">,
) => Promise<{ requeued: number; toReview: number }>;

/** A button under a Zalo message. `payload` comes from buildAbsenceQuickReply(). */
export type ReplyButton =
  | { kind: "quick_reply"; title: string; payload: string }
  | { kind: "link"; title: string; url: string };

/**
 * For the delivery worker: whether a message answers a parent's Zalo message, whom to send it to and with
 * which buttons. null for every other message. Reads absence_conversation, inbound_message and guardian_channel_link.
 */
export type ReadZaloReply = (
  tx: Tx,
  messageId: string,
) => Promise<{ zaloUserId: string | null; fresh: boolean; buttons: ReplyButton[] } | null>;
