import type { InboundMessageStatus } from "@/db/schema";
import type { AbsenceQuickReplyPayload } from "@/lib/messaging/inbound/quick-reply";

export const UNMATCHED_PAGE_SIZE = 50;

/** What the list shows of a message. The sender's Zalo id is never read. */
export type UnmatchedContent =
  | { kind: "text"; text: string }
  | { kind: "unsupported"; caption: string | null }
  | { kind: "absence"; fromDate: string | null; toDate: string | null; reason: AbsenceQuickReplyPayload["reason"] | null };

export type UnmatchedMessage = { id: string; receivedAt: Date; status: InboundMessageStatus; content: UnmatchedContent };

export type UnmatchedCursor = { createdAt: string; id: string };

export type UnmatchedPage = { rows: UnmatchedMessage[]; nextCursor: UnmatchedCursor | null };
