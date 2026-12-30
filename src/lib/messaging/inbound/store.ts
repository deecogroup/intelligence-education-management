// Stores an incoming message once and matches it to a parent (ADR 0028 §4 and §5): one short transaction as the
// `system` actor of the center, no network call. With FEATURE_ABSENCE_MESSAGES on, a matched message gets its
// reading job in the same transaction (#136, ADR 0030 §2). Not audited: the row is the record. No "server-only":
// database tests import it.
import { and, eq } from "drizzle-orm";
import { guardianChannelLink, inboundMessage, withSystemActor, type InboundMessageStatus, type Tx } from "@/db";
import { ABSENCE_GATHER_SECONDS } from "@/features/absence-messages/types";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { appJobSender, type InboundJobSender } from "@/lib/messaging/queue/jobs";
import { metrics } from "@/lib/observability/metrics";
import { parseQuickReply } from "./quick-reply";
import type { IncomingContent, IncomingMessage } from "./zalo-event";

type Db = Parameters<typeof withSystemActor>[2];

export type StoredMessage = { outcome: "stored" | "duplicate"; matched: boolean };

/** Tests only; the defaults are the feature flag and the app's queue. */
export type StoreOptions = { enabled?: boolean; jobs?: InboundJobSender };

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

/** What is kept of a message (ADR 0028 §5). */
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
  options: StoreOptions = {},
): Promise<StoredMessage> {
  return withSystemActor(
    tenantId,
    async (tx) => {
      const [link] = await tx
        .select({ guardianId: guardianChannelLink.guardianId })
        .from(guardianChannelLink)
        .where(and(eq(guardianChannelLink.channel, "zalo"), eq(guardianChannelLink.externalUserId, message.senderId)));
      const now = new Date();
      const fields = storedFields(message.content, !!link);
      const rows = await tx
        .insert(inboundMessage)
        .values({
          tenantId,
          channel: "zalo",
          externalId: message.externalId,
          senderZaloUserId: message.senderId,
          matchedGuardianId: link?.guardianId ?? null,
          receivedAt: message.sentAt && message.sentAt <= now ? message.sentAt : now,
          ...fields,
        })
        .onConflictDoNothing({ target: [inboundMessage.tenantId, inboundMessage.channel, inboundMessage.externalId] })
        .returning({ id: inboundMessage.id });
      if (rows.length > 0 && link && fields.status === "received" && (options.enabled ?? absenceMessagesEnabled())) {
        await queueReading(tx, tenantId, link.guardianId, options.jobs);
      }
      return { outcome: rows.length > 0 ? "stored" : "duplicate", matched: !!link };
    },
    db,
  );
}
