import "server-only";
import { anonymousContext, messageSendLog, withTenant } from "@/db";
import type { Locale } from "@/i18n/config";
import { maskPhone, normalizeVnPhone } from "@/lib/phone";
import { getOneTimeCodeChannel } from "./channels";
import { ONE_TIME_CODE_PATTERN, renderOneTimeCodeText } from "./template";
import type { ChannelResult, MessageChannelName, MessagePurpose, OneTimeCodeChannel, SendResult } from "./types";

export type SendLogEntry = {
  tenantId: string;
  channel: MessageChannelName;
  purpose: MessagePurpose;
  recipientMasked: string;
  status: "sent" | "refused" | "failed";
  errorCode: "invalid_phone" | "fake_phone_refused" | "send_failed" | null;
};

/**
 * Writes one `message_send_log` row in its own transaction, as the anonymous (sign-in) actor
 * (the table accepts inserts only from the `anonymous` and `system` actors, drizzle/0008). No
 * RETURNING: only owners may read it. The message queue will write as `system` instead.
 */
export async function writeSendLog(entry: SendLogEntry): Promise<void> {
  await withTenant(anonymousContext(entry.tenantId), async (tx) => {
    await tx.insert(messageSendLog).values(entry);
  });
}

export type SendOneTimeCodeInput = {
  tenantId: string;
  centerName: string;
  /** As the person typed it; normalised here. */
  phone: string;
  /** Six digits. */
  code: string;
  purpose: MessagePurpose;
  locale: Locale;
};

export type SendOneTimeCodeDeps = {
  channel: OneTimeCodeChannel | null;
  writeLog: (entry: SendLogEntry) => Promise<void>;
};

function statusOf(result: ChannelResult): Pick<SendLogEntry, "status" | "errorCode"> {
  if (result.ok) return { status: "sent", errorCode: null };
  return { status: result.error === "send_failed" ? "failed" : "refused", errorCode: result.error };
}

/**
 * Sends a one-time code through the channel OTP_CHANNEL selects and logs the attempt with a
 * masked phone (ADR 0009 §3). The code is never logged, stored here or put in an error.
 *
 * Call it **outside** any open database transaction: it may do network I/O. #43 commits the
 * hashed code first (with getOneTimeCodeRoute() as its channel), then calls this.
 *
 * - Invalid phone: `invalid_phone`, nothing logged (an invalid number cannot be masked).
 * - Codes disabled (OTP_CHANNEL unset on staging/production): `channel_not_configured`, nothing logged.
 * - Otherwise one log row per attempt: sent, refused (guard) or failed. A channel that throws
 *   counts as `send_failed`; a log write that fails throws.
 */
export async function sendOneTimeCode(
  input: SendOneTimeCodeInput,
  deps: SendOneTimeCodeDeps = { channel: getOneTimeCodeChannel(), writeLog: writeSendLog },
): Promise<SendResult> {
  if (!ONE_TIME_CODE_PATTERN.test(input.code)) throw new Error("sendOneTimeCode: the code must be six digits");
  const phone = normalizeVnPhone(input.phone);
  const masked = phone && maskPhone(phone);
  if (!phone || !masked) return { ok: false, error: "invalid_phone" };
  if (!deps.channel) return { ok: false, error: "channel_not_configured" };

  const text = renderOneTimeCodeText({ locale: input.locale, centerName: input.centerName, code: input.code });
  let result: ChannelResult;
  try {
    result = await deps.channel.send({
      tenantId: input.tenantId,
      phone,
      centerName: input.centerName,
      code: input.code,
      text,
      locale: input.locale,
    });
  } catch {
    // Provider errors may echo the message (and so the code): never keep or rethrow them.
    result = { ok: false, error: "send_failed" };
  }

  await deps.writeLog({
    tenantId: input.tenantId,
    channel: deps.channel.name,
    purpose: input.purpose,
    recipientMasked: masked,
    ...statusOf(result),
  });
  return result;
}
