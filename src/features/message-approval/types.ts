// Approval queue (issue #130 AC4). Plain types and constants, no I/O.
import type { MessageType } from "@/db/schema";

/** Messages per page of the queue (keyset on `(created_at, id)`, oldest first). */
export const APPROVAL_PAGE_SIZE = 50;
/** Most messages one approve or discard call takes (the page is at most 50: this is the hard cap). */
export const APPROVAL_MAX_IDS = 200;

export type WaitingMessage = {
  id: string;
  createdAt: Date;
  sendAfter: Date;
  branchId: string;
  branchName: string;
  messageType: MessageType;
  studentId: string;
  studentName: string;
  recipientKind: "guardian" | "student";
  requestedByName: string | null;
};

/** Keyset position: `created_at` at microsecond precision (an ISO string) and the id. */
export type ApprovalCursor = { createdAt: string; id: string };

export type WaitingPage = { rows: WaitingMessage[]; nextCursor: ApprovalCursor | null };

export type ApprovalOutcome = { done: number; skipped: number };
