// Stores an incoming message once and matches it to a parent (ADR 0028 §4 and §5), and applies what links a parent
// to a Zalo user (ADR 0029 §2 to §5; the caller checks FEATURE_ZALO_LINKING): a link code sent as a message, a
// shared phone number, follow and unfollow. One short transaction each as the `system` actor of the center, no
// network call: a code's expiry is checked with the transaction's start time, so nothing slow may come before it.
// With FEATURE_ABSENCE_MESSAGES on, a matched message gets its reading job in the same transaction, last (#136, ADR
// 0030 §2); a link code never does. Stored messages are not audited: the row is the record (a new link is, in
// zalo-link/links.ts). No "server-only": database tests import it.
import { and, eq } from "drizzle-orm";
import { guardianChannelLink, inboundMessage, withSystemActor, type InboundMessageStatus, type Tx } from "@/db";
import { ABSENCE_GATHER_SECONDS } from "@/features/absence-messages/types";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { appJobSender, type InboundJobSender } from "@/lib/messaging/queue/jobs";
import { metrics } from "@/lib/observability/metrics";
import { normalizeVnPhone } from "@/lib/phone";
import { parseLinkCode, redactLinkCodes } from "../zalo-link/code";
import { linkSharedPhone, recordFollowEvent, redeemLinkCode, type LinkCodeResult, type SharedPhoneResult } from "../zalo-link/links";
import { parseQuickReply } from "./quick-reply";
import type { IncomingContact, IncomingContent, IncomingFollow, IncomingMessage } from "./zalo-event";

type Db = Parameters<typeof withSystemActor>[2];

/** `linked` and `already_linked`: the text was a link code, and it is not stored. */
export type StoredMessage = { outcome: "stored" | "duplicate" | "linked" | "already_linked"; matched: boolean };

export type StoreOptions = {
  /** Read link codes (FEATURE_ZALO_LINKING, checked by the caller). */
  linking?: boolean;
  /** Tests only; the defaults are FEATURE_ABSENCE_MESSAGES and the app's queue. */
  enabled?: boolean;
  jobs?: InboundJobSender;
};

/**
 * In a savepoint: a message is never lost because its job could not be sent. The sweep sends it later.
 * A short delay, so that messages written one after the other are read together.
 */
async function queueReading(tx: Tx, tenantId: string, guardianId: string, jobs: InboundJobSender | undefined): Promise<void> {
  try {
    await tx.transaction((sp) =>
      (jobs ?? appJobSender()).sendInboundProcess(sp, { tenantId, guardianId }, new Date(Date.now() + ABSENCE_GATHER_SECONDS * 1000)),
    );
  } catch {
    // Counted only: a queue error can repeat the query's values.
    metrics().countError("inbound.process", "enqueue");
  }
}

/** Why a code or a shared phone number did not link; kept in the stored row's payload. */
export type LinkCodeProblem = Exclude<LinkCodeResult["outcome"], "linked" | "already_linked">;
export type ContactProblem = Exclude<SharedPhoneResult["outcome"], "linked"> | "invalid_phone";

/** What is kept of a message (ADR 0028 §5). No stored text keeps a link code (ADR 0029, review finding 7). */
export function storedFields(
  content: IncomingContent,
  matched: boolean,
): { body: string | null; payload: Record<string, unknown> | null; status: InboundMessageStatus } {
  const whenClear: InboundMessageStatus = matched ? "received" : "needs_review";
  if (content.type === "unsupported") {
    const body = content.caption === null ? null : redactLinkCodes(content.caption);
    return { body, payload: { kind: "unsupported", event: content.event }, status: "needs_review" };
  }
  const reply = parseQuickReply(content.text);
  if (reply.kind === "absence") return { body: null, payload: reply.payload, status: whenClear };
  return { body: redactLinkCodes(content.text), payload: null, status: reply.kind === "invalid" ? "needs_review" : whenClear };
}

/** The event's own time, or now when that is missing or in the future. */
function receivedAt(sentAt: Date | null): Date {
  const now = new Date();
  return sentAt && sentAt <= now ? sentAt : now;
}

/** Writes the row, or nothing for a repeated delivery. */
async function insertOnce(tx: Tx, row: typeof inboundMessage.$inferInsert): Promise<"stored" | "duplicate"> {
  const rows = await tx
    .insert(inboundMessage)
    .values(row)
    .onConflictDoNothing({ target: [inboundMessage.tenantId, inboundMessage.channel, inboundMessage.externalId] })
    .returning({ id: inboundMessage.id });
  return rows.length > 0 ? "stored" : "duplicate";
}

/**
 * `externalId` is required here: the caller gives a message without Zalo's id one of its own. A repeated delivery
 * writes nothing. The sender is matched only by the center's own link: never by phone, name or text. With
 * `linking`, a text that is as a whole a link code is used up instead; a code that does not work is stored for
 * review without the code.
 * Throws TenantNotActiveError for a center that is not active.
 */
export async function storeInboundMessage(
  tenantId: string,
  message: IncomingMessage & { externalId: string },
  db?: Db,
  { linking = false, enabled, jobs }: StoreOptions = {},
): Promise<StoredMessage> {
  const code = linking && message.content.type === "text" ? parseLinkCode(message.content.text) : null;
  return withSystemActor(
    tenantId,
    async (tx) => {
      let problem: LinkCodeProblem | null = null;
      if (code) {
        const used = await redeemLinkCode(tx, { code, zaloUserId: message.senderId });
        if (used.outcome === "linked" || used.outcome === "already_linked") return { outcome: used.outcome, matched: true };
        problem = used.outcome;
      }
      const [link] = await tx
        .select({ guardianId: guardianChannelLink.guardianId })
        .from(guardianChannelLink)
        .where(and(eq(guardianChannelLink.channel, "zalo"), eq(guardianChannelLink.externalUserId, message.senderId)));
      const fields = problem
        ? { body: null, payload: { kind: "link_code", outcome: problem }, status: "needs_review" as const }
        : storedFields(message.content, !!link);
      const outcome = await insertOnce(tx, {
        tenantId,
        channel: "zalo",
        externalId: message.externalId,
        senderZaloUserId: message.senderId,
        matchedGuardianId: link?.guardianId ?? null,
        receivedAt: receivedAt(message.sentAt),
        ...fields,
      });
      if (outcome === "stored" && link && fields.status === "received" && (enabled ?? absenceMessagesEnabled())) {
        await queueReading(tx, tenantId, link.guardianId, jobs);
      }
      return { outcome, matched: !!link };
    },
    db,
  );
}

/**
 * A shared phone number (ADR 0029 §3). It links only a proven number of exactly one parent; then nothing is stored.
 * Anything else is stored once for review, with the number when it is one and no parent.
 */
export async function storeSharedPhone(
  tenantId: string,
  contact: IncomingContact & { externalId: string },
  { proven }: { proven: boolean },
  db?: Db,
): Promise<StoredMessage> {
  const phone = normalizeVnPhone(contact.phone);
  return withSystemActor(
    tenantId,
    async (tx) => {
      let problem: ContactProblem = "invalid_phone";
      if (phone) {
        const result = await linkSharedPhone(tx, { phone, zaloUserId: contact.senderId, proven });
        if (result.outcome === "linked") return { outcome: "linked" as const, matched: true };
        problem = result.outcome;
      }
      const outcome = await insertOnce(tx, {
        tenantId,
        channel: "zalo",
        externalId: contact.externalId,
        senderZaloUserId: contact.senderId,
        senderPhone: phone,
        matchedGuardianId: null,
        receivedAt: receivedAt(contact.sentAt),
        body: null,
        payload: { kind: "contact", outcome: problem },
        status: "needs_review",
      });
      return { outcome, matched: false };
    },
    db,
  );
}

/** Follow or unfollow (ADR 0029 §4). Nothing is kept of a person who is not linked, or of a late older event. */
export async function applyFollowEvent(tenantId: string, follow: IncomingFollow, db?: Db): Promise<{ outcome: "updated" | "unchanged" }> {
  const done = await withSystemActor(
    tenantId,
    (tx) => recordFollowEvent(tx, { zaloUserId: follow.senderId, kind: follow.type, at: follow.at }),
    db,
  );
  return { outcome: done ? "updated" : "unchanged" };
}
