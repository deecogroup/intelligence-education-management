import type { InboundMessageStatus } from "@/db/schema";
import type { AbsenceQuickReplyPayload } from "@/lib/messaging/inbound/quick-reply";
import type { ContactProblem, LinkCodeProblem } from "@/lib/messaging/inbound/store";

export const UNMATCHED_PAGE_SIZE = 50;

/** What the list shows of a message. The sender's Zalo id is never read. */
export type UnmatchedContent =
  | { kind: "text"; text: string }
  | { kind: "unsupported"; caption: string | null }
  // A shared phone number that did not link (ADR 0029 §3): the number, when valid, is what staff act on.
  | { kind: "contact"; outcome: ContactProblem; phone: string | null }
  // A link code that did not work (ADR 0029 §2). The code itself is never stored.
  | { kind: "linkCode"; outcome: LinkCodeProblem }
  | { kind: "absence"; fromDate: string | null; toDate: string | null; reason: AbsenceQuickReplyPayload["reason"] | null };

export type UnmatchedMessage = { id: string; receivedAt: Date; status: InboundMessageStatus; content: UnmatchedContent };

export type UnmatchedCursor = { createdAt: string; id: string };

export type UnmatchedPage = { rows: UnmatchedMessage[]; nextCursor: UnmatchedCursor | null };
