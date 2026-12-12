// Message log (issue #131, slice B). Plain types and constants, no I/O: shared by the service,
// the screens and the tests. Contract: architecture.md §4 "Migrated: message log and the retry
// by hand", ADR 0011 §3e.
import type {
  GuardianRelationship,
  MessageApprovalDecision,
  MessageError,
  MessageRetryableError,
  MessageStatus,
  MessageType,
} from "@/db/schema";

/** Messages per page of the log (keyset on `(created_at, id)`). */
export const MESSAGE_LOG_PAGE_SIZE = 50;
/** Messages per page of a student's Messages section. */
export const STUDENT_MESSAGES_PAGE_SIZE = 20;
/** The log opens on the last this many days (today included) when no range is given. */
export const MESSAGE_LOG_DEFAULT_DAYS = 30;

/** Where a message was opened from (the `source` of the `message.viewed` audit entry). */
export const MESSAGE_VIEW_SOURCES = ["log", "student_profile"] as const;
export type MessageViewSource = (typeof MESSAGE_VIEW_SOURCES)[number];

/** Message channels the log shows (`message.channel`). */
export const LOG_CHANNELS = ["fake", "sms", "zalo"] as const;
export type MessageLogChannel = (typeof LOG_CHANNELS)[number];

export type MessageLogFilters = {
  /** Local day `YYYY-MM-DD` in the tenant's time zone, inclusive. */
  from: string;
  /** Local day `YYYY-MM-DD`, inclusive. */
  to: string;
  branchId: string | null;
  types: MessageType[];
  /** Empty = every status but `forwarded` (defaults row 235). */
  statuses: MessageStatus[];
  studentId: string | null;
};

/**
 * Keyset position: the `created_at` of the last row of the page at microsecond precision (an ISO
 * string, so no digit is lost in a JavaScript Date) and its id.
 */
export type MessageLogCursor = { createdAt: string; id: string };

export type MessageLogRow = {
  id: string;
  createdAt: Date;
  sentAt: Date | null;
  branchId: string;
  branchName: string;
  studentId: string;
  studentName: string;
  recipientKind: "guardian" | "student";
  recipientName: string;
  relationship: GuardianRelationship | null;
  /** `*******123`, never a full number. */
  recipientPhoneMasked: string | null;
  messageType: MessageType;
  channel: MessageLogChannel | null;
  status: MessageStatus;
  errorCode: MessageError | null;
  retryErrorCode: MessageRetryableError | null;
  retried: boolean;
  /**
   * What the approver decided about a message that waited for approval (0141, #130): `discarded`
   * rows are `cancelled` and were never sent. Null for messages that never waited, or still wait.
   */
  approvalDecision: MessageApprovalDecision | null;
  /** Whole đồng. */
  costVnd: number | null;
};

export type MessageLogTotals = { count: number; costVnd: number };

export type MessageLogPage = {
  rows: MessageLogRow[];
  totals: MessageLogTotals;
  nextCursor: MessageLogCursor | null;
};

export type StudentMessagesPage = { rows: MessageLogRow[]; nextCursor: MessageLogCursor | null };

export type MessageRelated = {
  type: "class_session" | "lesson_report" | "exercise" | "enrolment" | "absence_report" | "student" | "schedule_notice" | "class_enrolment";
  id: string;
  /** Null when the record is gone or the caller cannot read it (the screen says so). */
  label: string | null;
  /** Null when `label` is null, and for a record without a page of its own (a schedule notice). */
  href: string | null;
};

export type MessageDetail = MessageLogRow & {
  renderedText: string | null;
  attempts: number;
  lastAttemptAt: Date | null;
  sendAfter: Date;
  requestedByName: string | null;
  retriedAt: Date | null;
  retriedByName: string | null;
  /** Who approved or discarded it, and when (null while it waits or when it never waited). */
  approvalDecidedByName: string | null;
  approvalDecidedAt: Date | null;
  related: MessageRelated;
  canRetry: boolean;
  /** A waiting message the caller may approve or discard (`message_approval` write at its branch). */
  canDecide: boolean;
};

export const RETRY_REFUSALS = ["not_found", "not_failed", "send_unknown", "already_retried"] as const;
export type RetryRefusal = (typeof RETRY_REFUSALS)[number];
export type RetryResult = { ok: true } | { ok: false; reason: RetryRefusal };
