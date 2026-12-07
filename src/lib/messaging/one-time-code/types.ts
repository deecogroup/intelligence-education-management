// Message channel adapter for portal one-time codes (issue #42, ADR 0009 §3).
import type { MESSAGE_CHANNELS, MESSAGE_PURPOSES, ONE_TIME_CODE_CHANNELS } from "@/db/schema";
import type { Locale } from "@/i18n/config";

/** The delivery adapter: `fake` stands in for a real channel and never leaves the process. */
export type MessageChannelName = (typeof MESSAGE_CHANNELS)[number];
/** What the person is told and what `one_time_code.channel` stores (`sms` for the fake channel). */
export type OneTimeCodeRoute = (typeof ONE_TIME_CODE_CHANNELS)[number];
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number];

/** Why a channel did not take a message. Codes only, never provider text. */
export type ChannelError = "invalid_phone" | "fake_phone_refused" | "send_failed";
export type ChannelResult = { ok: true } | { ok: false; error: ChannelError };

export type SendError = ChannelError | "channel_not_configured";
export type SendResult = { ok: true } | { ok: false; error: SendError };

export type OneTimeCodeMessage = {
  tenantId: string;
  /** Already normalised (normalizeVnPhone). */
  phone: string;
  centerName: string;
  code: string;
  /** The rendered text (./template.ts). Channels send this; they never build their own. */
  text: string;
  locale: Locale;
};

export interface OneTimeCodeChannel {
  readonly name: MessageChannelName;
  readonly route: OneTimeCodeRoute;
  /** Must not throw for delivery problems: return `send_failed`. Never put the code in errors. */
  send(message: OneTimeCodeMessage): Promise<ChannelResult>;
}
