// Contract of the staff review queue of parents' absence messages (issue #134, ADR 0030 §8, migration 0191). The
// build list is in architecture.md "Migrated: absence review queue". Types and constants only.
import type { AbsenceReviewReason, Tx } from "@/db";
import type { ReasonChoice } from "@/features/portal-absence/schema";
import type { AbsenceField } from "@/lib/ai/absence/types";
import type { AuditRequest, PageViewRequest } from "@/lib/audit";
import type { Result } from "@/lib/errors";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { PermissionContext } from "@/lib/permissions/map";

/** Items on one page of the queue, oldest first. */
export const ABSENCE_REVIEW_PAGE_SIZE = 50;
/** Messages shown (and closed) with one item at most; app_absence_review_record takes up to 200. */
export const ABSENCE_REVIEW_MAX_MESSAGES = 100;
/** Staff may record an absence that began at most this many days ago (checked by the database, defaults row 496). */
export const ABSENCE_REVIEW_MAX_DAYS_BACK = 31;

/**
 * One item of the queue:
 * - `conversation`: the job started to read an absence and could not finish (`needs_review`, `no_answer` included);
 * - `messages`: a parent's messages in `needs_review` without a conversation. One item per parent. While the user also
 *   sees a `needs_review` conversation of that parent, these messages are shown beside it and are no item of their own.
 */
export type ReviewItemRef = { kind: "conversation"; id: string } | { kind: "messages"; guardianId: string };

/** What staff see of one message. The sender's Zalo id is never selected; a quick reply's child id is not resolved. */
export type ReviewMessageContent =
  | { kind: "text"; text: string }
  /** A picture, file or voice message: not stored, only that it was sent (ADR 0028 §5). */
  | { kind: "unsupported"; caption: string | null }
  | { kind: "button"; fromDate: string | null; toDate: string | null; reason: ReasonChoice | null };

export type ReviewMessage = { id: string; receivedAt: Date; content: ReviewMessageContent };

export type ReviewListRow = {
  ref: ReviewItemRef;
  guardianName: string;
  /** The child, once known. */
  studentName: string | null;
  /** null for ordinary messages. */
  reviewReason: AbsenceReviewReason | null;
  /** The first message, and the newest one with its text cut to one line by the screen. */
  waitingSince: Date;
  latest: ReviewMessage;
  /** Messages of the item, later replies included. */
  messageCount: number;
};
/** Keyset on (waitingSince, id of the conversation or parent); microseconds kept as text. */
export type ReviewCursor = { at: string; id: string };
export type ReviewPage = { rows: ReviewListRow[]; nextCursor: ReviewCursor | null };

export type ReviewChild = {
  studentId: string;
  fullName: string;
  /** `messages` consent is granted: without it the parent gets no confirmation, and the screen says so. */
  messagesConsent: boolean;
};

export type ReviewItem = {
  ref: ReviewItemRef;
  /** Send back unchanged: the conversation's version (null for ordinary messages). */
  version: number | null;
  guardian: { id: string; fullName: string; phone: string | null };
  reviewReason: AbsenceReviewReason | null;
  /** Questions the parent was asked. */
  followUpsAsked: number;
  /** Messages that belong to the conversation (empty for ordinary messages), oldest first. */
  messages: ReviewMessage[];
  /**
   * Beside a conversation: messages the parent sent that were not read as an absence. For a `messages` item: its
   * messages. Their ids go back as `messageIds`, so a message that arrives meanwhile stays in the queue.
   */
  replies: ReviewMessage[];
  /** What was read with certainty; fills the form in. */
  extracted: { studentId: string | null; fromDate: string | null; toDate: string | null; reason: ReasonChoice | null };
  missing: AbsenceField[];
  /** More than ABSENCE_REVIEW_MAX_MESSAGES: only the oldest are shown (and closed with the item). */
  hasMore: boolean;
  /** The parent's children at the user's branches. Empty: the item can only be dismissed. */
  children: ReviewChild[];
};

type ItemInput = { ref: ReviewItemRef; version: number | null; messageIds: string[] };
export type RecordFromReviewInput = ItemInput & {
  studentId: string;
  fromDate: string;
  /** Empty = one day. */
  toDate?: string;
  reason: ReasonChoice;
  /** Added to the reason as in the portal form (composeReason); more roles read it than the messages. */
  note?: string;
};
/** `note` is required for a conversation, optional for ordinary messages (defaults row 497). */
export type DismissReviewInput = ItemInput & { note?: string };

/** The row of app_absence_review_record(). */
export type ReviewRecordRow = {
  outcome: "recorded" | "already_recorded" | "stale" | "not_found" | "invalid_range" | "too_old" | "no_sessions";
  conversation_id: string | null;
  guardian_id: string | null;
  absence_report_id: string | null;
  branch_id: string | null;
  class_session_ids: string[];
  /** Sessions with a saved attendance mark: it stays as it is (defaults row 498). */
  marked_session_ids: string[];
};

export type RecordFromReviewResult = {
  absenceReportId: string;
  alreadyRecorded: boolean;
  lessonCount: number;
  markedCount: number;
  /**
   * `off`: the center switched this message type off; `already_filed`: the report had a confirmation to this parent
   * before. Consent is apart (ReviewChild.messagesConsent).
   */
  confirmation: "filed" | "off" | "already_filed";
};

export type ReviewReadDeps = { tx?: Tx; request?: PageViewRequest };
export type ReviewWriteDeps = { tx: Tx; request?: AuditRequest; jobs?: JobSender };

// service.ts. Each authorises `absence_reviews` first (403, audited), then reads and writes as the caller under row security.
export type ListReviewItems = (ctx: PermissionContext, cursor: ReviewCursor | null, deps?: ReviewReadDeps) => Promise<ReviewPage>;
/** null: closed, or not visible to the user (404). */
export type GetReviewItem = (ctx: PermissionContext, ref: ReviewItemRef, deps?: ReviewReadDeps) => Promise<ReviewItem | null>;
export type RecordFromReview = (deps: ReviewWriteDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<RecordFromReviewResult>>;
export type DismissReviewItem = (deps: ReviewWriteDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<{ done: true }>>;
