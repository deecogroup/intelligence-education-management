// Stores an incoming message once and matches it to a parent (ADR 0027 §4 and §5): one short transaction as the
// `system` actor of the center, no network call and no job. Not audited: the row is the record. No "server-only":
// database tests import it.
import { and, eq } from "drizzle-orm";
import { guardianChannelLink, inboundMessage, withSystemActor, type InboundMessageStatus } from "@/db";
import { parseQuickReply } from "./quick-reply";
import type { IncomingContent, IncomingMessage } from "./zalo-event";

type Db = Parameters<typeof withSystemActor>[2];

export type StoredMessage = { outcome: "stored" | "duplicate"; matched: boolean };

/** What is kept of a message (ADR 0027 §5). */
export function storedFields(
  content: IncomingContent,
  matched: boolean,
): { body: string | null; payload: Record<string, unknown> | null; status: InboundMessageStatus } {
  const whenClear: InboundMessageStatus = matched ? "received" : "needs_review";
  if (content.type === "unsupported") {
    return { body: content.caption, payload: { kind: "unsupported", event: content.event }, status: "needs_review" };
  }
  const reply = parseQuickReply(content.text);
  if (reply.kind === "absence") return { body: null, payload: reply.payload, status: whenClear };
  return { body: content.text, payload: null, status: reply.kind === "invalid" ? "needs_review" : whenClear };
}

/**
 * `externalId` is required here: the caller gives a message without Zalo's id one of its own. A repeated delivery
 * writes nothing. The sender is matched only by the center's own link: never by phone, name or text.
 * Throws TenantNotActiveError for a center that is not active.
 */
export async function storeInboundMessage(
  tenantId: string,
  message: IncomingMessage & { externalId: string },
  db?: Db,
): Promise<StoredMessage> {
  return withSystemActor(
    tenantId,
    async (tx) => {
      const [link] = await tx
        .select({ guardianId: guardianChannelLink.guardianId })
        .from(guardianChannelLink)
        .where(and(eq(guardianChannelLink.channel, "zalo"), eq(guardianChannelLink.externalUserId, message.senderId)));
      const now = new Date();
      const rows = await tx
        .insert(inboundMessage)
        .values({
          tenantId,
          channel: "zalo",
          externalId: message.externalId,
          senderZaloUserId: message.senderId,
          matchedGuardianId: link?.guardianId ?? null,
          receivedAt: message.sentAt && message.sentAt <= now ? message.sentAt : now,
          ...storedFields(message.content, !!link),
        })
        .onConflictDoNothing({ target: [inboundMessage.tenantId, inboundMessage.channel, inboundMessage.externalId] })
        .returning({ id: inboundMessage.id });
      return { outcome: rows.length > 0 ? "stored" : "duplicate", matched: !!link };
    },
    db,
  );
}
