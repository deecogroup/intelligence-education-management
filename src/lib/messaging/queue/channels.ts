// Delivery channels of the message queue (issue #80), behind the same adapter shape as the
// one-time code channel of #42 (ADR 0009 §3): a channel has a stored name (`message.channel`)
// and a route (which template it sends), never throws for a delivery problem, never returns
// provider text, and a real channel runs refuseUnsafeRecipient() before any network call.
// Order: Zalo first, SMS second (#80 AC1, defaults row 26); a permanent Zalo failure falls back
// to SMS once.
import { randomUUID } from "node:crypto";
import type { MessageTemplateChannel } from "@/db/schema";
import type { ReplyButton } from "@/features/absence-messages/types";
import type { Env } from "@/lib/env";
import type { MessageChannelName } from "@/lib/messaging/one-time-code/types";
import { createCredentialCipher } from "@/lib/messaging/credentials/cipher";
import { createCredentialStore, type CredentialStoreDb } from "@/lib/messaging/credentials/store";
import { createZaloChannel } from "@/lib/messaging/zalo/channel";
import { createZaloClient, type FetchLike } from "@/lib/messaging/zalo/client";
import { createTokenManager } from "@/lib/messaging/zalo/token";

/** Why a channel did not take a message. Codes only (MESSAGE_ERRORS), never provider text. */
export type QueueChannelError =
  | "invalid_phone"
  | "fake_phone_refused"
  | "send_failed"
  | "rejected"
  | "template_missing"
  | "channel_not_configured"
  | "channel_auth_failed"
  | "send_unknown";

/** Failures that will not pass by retrying: the next route is tried instead (Zalo → SMS), ADR 0020 §5. */
export const PERMANENT_CHANNEL_ERRORS: ReadonlySet<QueueChannelError> = new Set([
  "invalid_phone",
  "fake_phone_refused",
  "rejected",
  "template_missing",
  "channel_not_configured",
]);

/**
 * Failures that end the message at once: no retry and no SMS. `channel_auth_failed`: the center's
 * login is refused, retrying cannot help (a person retries by hand after reconnecting).
 * `send_unknown`: the request went out and no answer came, so the family may have the message.
 */
export const TERMINAL_CHANNEL_ERRORS: ReadonlySet<QueueChannelError> = new Set(["channel_auth_failed", "send_unknown"]);

/** Something the platform should be told about, besides the failed message (ADR 0020 §6). */
export type ChannelAlertKind = "channel_balance";

export type QueueChannelResult =
  | { ok: true; providerMessageId: string; costVnd: number }
  | { ok: false; error: QueueChannelError; alert?: ChannelAlertKind };

export type QueueChannelMessage = {
  tenantId: string;
  messageId: string;
  /** Normalised phone of record (app_message_recipient). */
  phone: string;
  /** The rendered text; channels send this and never build their own. */
  text: string;
  /** Zalo ZNS template id of the center's override, when registered. */
  zaloTemplateId: string | null;
  /**
   * The values of the template's placeholders by our names (`ten_hoc_vien`), what a ZNS template
   * message is filled from. Never contains more than the template uses.
   */
  params: Readonly<Record<string, string>>;
  /** The Zalo user id of a follower who wrote to the center (#136); null: the message goes to the phone. */
  zaloUserId: string | null;
  /** Buttons under a follower message (#136); only the Zalo route shows them. */
  buttons?: readonly ReplyButton[];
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

type ChannelConfig = Pick<Env, "MESSAGE_CHANNEL"> &
  Partial<Pick<Env, "DEPLOY_ENV" | "ZALO_APP_ID" | "ZALO_APP_SECRET" | "CHANNEL_CREDENTIAL_KEY" | "CHANNEL_CREDENTIAL_KEY_PREVIOUS">>;

export type ChannelSetDeps = {
  /** One line, at startup, when Zalo is selected but disabled. Never a secret. */
  log?: (line: string) => void;
  fetch?: FetchLike;
  now?: () => Date;
  /** Tests only: the database (defaults to the app pool). */
  db?: CredentialStoreDb;
};

export type ChannelSet = {
  channels: QueueChannel[];
  /** The Zalo login keep-alive of the minute sweep (ADR 0020 §4); absent unless Zalo is on. */
  keepAlive?: (tenantId: string) => Promise<"not_due" | "refreshed" | "failed" | "channel_auth_failed">;
};

const fakeChannels = () => [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];

/**
 * The channels MESSAGE_CHANNEL selects, in delivery order (Zalo, then SMS), and what keeps the
 * Zalo login alive. No channel when none is configured (production without a real channel): the
 * worker then records `channel_not_configured`. With `zalo` and no Zalo settings the adapter is
 * disabled: the fake channels outside production, none in production (`fake` stays refused
 * there, ADR 0009), and one log line says so. Real SMS does not exist yet: the SMS route is the
 * fake channel outside production and absent in production.
 */
export function buildChannelSet(config: ChannelConfig, deps: ChannelSetDeps = {}): ChannelSet {
  switch (config.MESSAGE_CHANNEL) {
    case null:
      return { channels: [] };
    case "fake":
      return { channels: fakeChannels() };
    case "zalo": {
      const { ZALO_APP_ID: appId, ZALO_APP_SECRET: appSecret, CHANNEL_CREDENTIAL_KEY: key } = config;
      const production = config.DEPLOY_ENV === "production";
      if (!appId && !appSecret && !key) {
        deps.log?.(
          `message channel: Zalo is disabled (ZALO_APP_ID, ZALO_APP_SECRET and CHANNEL_CREDENTIAL_KEY are not set); ${production ? "no channel is used" : "using the fake channels"}`,
        );
        return { channels: production ? [] : fakeChannels() };
      }
      if (!appId || !appSecret || !key) throw new Error("MESSAGE_CHANNEL=zalo needs ZALO_APP_ID, ZALO_APP_SECRET and CHANNEL_CREDENTIAL_KEY together");
      const client = createZaloClient({ appId, appSecret, fetch: deps.fetch });
      const tokens = createTokenManager({
        store: createCredentialStore({ db: deps.db }),
        cipher: createCredentialCipher(key, config.CHANNEL_CREDENTIAL_KEY_PREVIOUS),
        client,
        now: deps.now,
        log: deps.log,
      });
      const zalo = createZaloChannel({ client, tokens, production, log: deps.log });
      return {
        channels: production ? [zalo] : [zalo, createFakeQueueChannel("sms")],
        async keepAlive(tenantId) {
          const r = await tokens.refreshIfStale(tenantId);
          if (r === null) return "not_due";
          if (r.ok) return "refreshed";
          return r.error === "channel_auth_failed" ? "channel_auth_failed" : "failed";
        },
      };
    }
  }
}

export function getQueueChannels(config: ChannelConfig, deps: ChannelSetDeps = {}): QueueChannel[] {
  return buildChannelSet(config, deps).channels;
}
