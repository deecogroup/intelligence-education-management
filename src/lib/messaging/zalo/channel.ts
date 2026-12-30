// The Zalo queue channel (issue #81, ADR 0020): ZNS template messages by phone number and OA
// messages to followers by Zalo user id. Never throws for a delivery problem, never returns
// provider text, runs refuseUnsafeRecipient() before any network call. Only DEPLOY_ENV=production
// sends to families: anywhere else ZNS goes in Zalo's development mode and follower messages
// (which have no such mode) are refused. There is no variable to override this.
import { refuseUnsafeRecipient } from "../one-time-code/guard";
import type { QueueChannel, QueueChannelMessage, QueueChannelResult } from "../queue/channels";
import type { SendResult, ZaloClient } from "./client";
import { mapZnsError } from "./errors";
import type { TokenManager } from "./token";

export type ZaloChannelDeps = {
  client: ZaloClient;
  tokens: TokenManager;
  /** True only for DEPLOY_ENV=production. */
  production: boolean;
  /** Receives lines with the message id and Zalo's error number only, never Zalo's text or a token. */
  log?: (line: string) => void;
};

/** `0912345678` to `84912345678` (Zalo wants the country code and no plus). */
export function zaloPhone(phone: string): string {
  return `84${phone.replace(/^0/, "")}`;
}

export function createZaloChannel(deps: ZaloChannelDeps): QueueChannel {
  type Sender = (accessToken: string) => Promise<SendResult>;

  function senderFor(m: QueueChannelMessage): Sender {
    if (m.zaloUserId) {
      return (accessToken) => deps.client.sendFollowerText({ accessToken, userId: m.zaloUserId!, text: m.text, buttons: m.buttons });
    }
    return (accessToken) =>
      deps.client.sendTemplate({
        accessToken,
        phone: zaloPhone(m.phone),
        templateId: m.zaloTemplateId!,
        templateData: { ...m.params },
        trackingId: m.messageId,
        development: !deps.production,
      });
  }

  function toResult(r: SendResult, messageId: string): QueueChannelResult | "token_expired" {
    switch (r.kind) {
      case "ok":
        // The answer has no price (ADR 0020 §7); cost tracking needs the template's price.
        return { ok: true, providerMessageId: r.messageId, costVnd: 0 };
      case "unavailable":
        return { ok: false, error: "send_failed" };
      case "unknown":
        return { ok: false, error: "send_unknown" };
      case "error": {
        deps.log?.(`zalo: message ${messageId} refused with error number ${r.code}`);
        const m = mapZnsError(r.code);
        if (m.kind === "token_expired") return "token_expired";
        return m.alert ? { ok: false, error: m.error, alert: m.alert } : { ok: false, error: m.error };
      }
    }
  }

  return {
    name: "zalo",
    route: "zalo",
    async send(message) {
      if (message.zaloUserId) {
        // A follower message has no development mode, so it is never sent outside production.
        if (!deps.production) return { ok: false, error: "rejected" };
      } else {
        const refusal = refuseUnsafeRecipient(message.phone);
        if (refusal) return { ok: false, error: refusal };
        if (!message.zaloTemplateId) return { ok: false, error: "template_missing" };
      }
      const send = senderFor(message);
      let token = await deps.tokens.getAccessToken(message.tenantId);
      if (!token.ok) return { ok: false, error: token.error };
      let outcome = toResult(await send(token.accessToken), message.messageId);
      if (outcome === "token_expired") {
        // Zalo refused the token: refresh and send once more; refused again is a failed login.
        token = await deps.tokens.getAccessToken(message.tenantId, token.accessTokenEncrypted);
        if (!token.ok) return { ok: false, error: token.error };
        outcome = toResult(await send(token.accessToken), message.messageId);
        if (outcome === "token_expired") return { ok: false, error: "channel_auth_failed" };
      }
      return outcome;
    },
  };
}
