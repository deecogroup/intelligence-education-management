import "server-only";
import { sql } from "drizzle-orm";
import { readZaloReply } from "@/features/absence-messages/reply";
import type { ReplyButton } from "@/features/absence-messages/types";
import { withSystemActor, type MessageRecipientKind, type MessageTemplateChannel, type MessageType } from "@/db";
import { env, isDevLike } from "@/lib/env";

/**
 * A family message the fake channel "delivered" (issue #80), for /dev/outbox. The worker is a
 * separate process, so these come from the `message` rows (channel `fake`, status `sent`), not
 * from the in-memory outbox of one-time codes.
 */
export type QueueOutboxEntry = {
  id: string;
  messageType: MessageType;
  recipientKind: MessageRecipientKind;
  /** The template's route: what a real channel would have used. */
  route: MessageTemplateChannel | null;
  /** The recipient's phone of record now (generated fake data on local databases). */
  phone: string | null;
  text: string;
  sentAt: Date;
  /**
   * The buttons of an open absence question (#136), rebuilt as they were for the fake channel: nothing is stored,
   * so an answered question shows none.
   */
  buttons: ReplyButton[];
};

export const QUEUE_OUTBOX_LIMIT = 50;

/**
 * One center's newest fake-channel messages. Development and test deployments only (throws
 * elsewhere): it reads as the center's system actor, like the worker.
 */
export async function readQueueOutbox(tenantId: string): Promise<QueueOutboxEntry[]> {
  if (!isDevLike(env())) throw new Error("readQueueOutbox is for development and test deployments only");
  return withSystemActor(tenantId, async (tx) => {
    const rows = (await tx.execute(
      sql`select m.id, m.message_type, m.recipient_kind, coalesce(t.channel, d.channel) as route, r.phone,
                 m.rendered_text, m.sent_at
            from message m
            left join message_template t on t.id = m.template_id
            left join message_template_default d on d.id = m.default_template_id
            left join lateral app_message_recipient(m.id) r on true
           where m.channel = 'fake' and m.status = 'sent'
           order by m.sent_at desc, m.id
           limit ${QUEUE_OUTBOX_LIMIT}`,
    )) as unknown as {
      id: string;
      message_type: MessageType;
      recipient_kind: MessageRecipientKind;
      route: MessageTemplateChannel | null;
      phone: string | null;
      rendered_text: string;
      sent_at: Date | string;
    }[];
    const buttons = new Map<string, ReplyButton[]>();
    for (const r of rows.filter((x) => x.message_type === "absence_follow_up")) {
      buttons.set(r.id, (await readZaloReply(tx, r.id))?.buttons ?? []);
    }
    return rows.map((r) => ({
      id: r.id,
      messageType: r.message_type,
      recipientKind: r.recipient_kind,
      route: r.route,
      phone: r.phone,
      text: r.rendered_text,
      sentAt: new Date(r.sent_at),
      buttons: buttons.get(r.id) ?? [],
    }));
  });
}
