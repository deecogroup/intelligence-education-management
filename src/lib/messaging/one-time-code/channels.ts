import "server-only";
import { env, isDevLike, type Env } from "@/lib/env";
import { addToOutbox } from "./outbox";
import type { OneTimeCodeChannel, OneTimeCodeRoute } from "./types";

/**
 * Stands in for SMS (defaults row 26) until a provider is chosen. Never does network I/O. In
 * development and test it keeps the message in the in-memory outbox for /dev/outbox; on
 * staging it discards it, so no code is held where nobody may read it (ADR 0009 §4).
 */
export function createFakeChannel(keepInOutbox: boolean): OneTimeCodeChannel {
  return {
    name: "fake",
    route: "sms",
    async send(message) {
      if (keepInOutbox) {
        addToOutbox({ tenantId: message.tenantId, phone: message.phone, code: message.code, text: message.text });
      }
      return { ok: true };
    },
  };
}

/**
 * The channel OTP_CHANNEL selects, or null when one-time codes are disabled (unset on staging
 * or production). parseEnv has already refused `fake` in production and the channels not
 * built yet, so the server does not start with them.
 */
export function getOneTimeCodeChannel(config: Pick<Env, "OTP_CHANNEL" | "DEPLOY_ENV"> = env()): OneTimeCodeChannel | null {
  switch (config.OTP_CHANNEL) {
    case null:
      return null;
    case "fake":
      return createFakeChannel(isDevLike(config));
    case "sms":
    case "zalo":
      // Unreachable: parseEnv refuses them until they are built (they will call refuseUnsafeRecipient).
      throw new Error(`OTP_CHANNEL=${config.OTP_CHANNEL} is not implemented yet`);
  }
}

/**
 * What #43 stores in `one_time_code.channel` before sending, and tells the person ("sent by
 * SMS"). Null when one-time codes are disabled.
 */
export function getOneTimeCodeRoute(config?: Pick<Env, "OTP_CHANNEL" | "DEPLOY_ENV">): OneTimeCodeRoute | null {
  return getOneTimeCodeChannel(config)?.route ?? null;
}
