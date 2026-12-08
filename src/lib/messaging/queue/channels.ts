// Delivery channels of the message queue (issue #80), behind the same adapter shape as the
// one-time code channel of #42 (ADR 0009 §3): a channel has a stored name (`message.channel`)
// and a route (which template it sends), never throws for a delivery problem, never returns
// provider text, and a real channel runs refuseUnsafeRecipient() before any network call.
// Order: Zalo first, SMS second (#80 AC1, defaults row 26); a permanent Zalo failure falls back
// to SMS once.
import { randomUUID } from "node:crypto";
import type { MessageTemplateChannel } from "@/db/schema";
import type { Env } from "@/lib/env";
import type { MessageChannelName } from "@/lib/messaging/one-time-code/types";

/** Why a channel did not take a message. Codes only (MESSAGE_ERRORS), never provider text. */
export type QueueChannelError = "invalid_phone" | "fake_phone_refused" | "send_failed" | "rejected";

/** Failures that will not pass by retrying: the next route is tried instead (Zalo → SMS). */
export const PERMANENT_CHANNEL_ERRORS: ReadonlySet<QueueChannelError> = new Set(["invalid_phone", "fake_phone_refused", "rejected"]);

export type QueueChannelResult =
  | { ok: true; providerMessageId: string; costVnd: number }
  | { ok: false; error: QueueChannelError };

export type QueueChannelMessage = {
  tenantId: string;
  messageId: string;
  /** Normalised phone of record (app_message_recipient). */
  phone: string;
  /** The rendered text; channels send this and never build their own. */
  text: string;
  /** Zalo ZNS template id of the center's override, when registered. */
  zaloTemplateId: string | null;
};

export interface QueueChannel {
  /** Stored in `message.channel`: `fake` for a fake channel, whatever its route. */
  readonly name: MessageChannelName;
  /** The template it sends (`message_template.channel`). */
  readonly route: MessageTemplateChannel;
  /** Must not throw for delivery problems. Cost in whole đồng (integer), 0 when free. */
  send(message: QueueChannelMessage): Promise<QueueChannelResult>;
}

/** Fake delivery for one route: sends nothing anywhere, costs 0, returns a fake provider id. */
export function createFakeQueueChannel(route: MessageTemplateChannel): QueueChannel {
  return {
    name: "fake",
    route,
    async send() {
      return { ok: true, providerMessageId: `fake-${route}-${randomUUID()}`, costVnd: 0 };
    },
  };
}

/**
 * The channels MESSAGE_CHANNEL selects, in delivery order (Zalo, then SMS). Empty when no
 * channel is configured (production until the Zalo and SMS stories): the worker then records
 * `channel_not_configured`.
 */
export function getQueueChannels(config: Pick<Env, "MESSAGE_CHANNEL">): QueueChannel[] {
  switch (config.MESSAGE_CHANNEL) {
    case null:
      return [];
    case "fake":
      return [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];
  }
}
