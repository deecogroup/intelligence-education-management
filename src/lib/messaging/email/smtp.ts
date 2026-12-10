import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { refuseUnsafeAddress, isSafeSubject } from "./guard";
import type { EmailChannel, EmailChannelError, EmailLogger } from "./types";

export type SmtpConfig = {
  host: string;
  port: number;
  /** Implicit TLS (port 465). Otherwise STARTTLS is required when the server offers it. */
  secure: boolean;
  /** With STARTTLS, refuse to send in plain text. Off only for a local test server in development. */
  requireTls: boolean;
  user: string | null;
  password: string | null;
  /** Sender, e.g. `no-reply@example.com` or `Name <no-reply@example.com>`. */
  from: string;
};

/** The part of a nodemailer transport the driver uses (so tests pass a mock). */
export interface SmtpTransport {
  sendMail(mail: { from: string; to: string; subject: string; text: string }): Promise<{ messageId?: string }>;
}

const CONNECT_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 20_000;

export function createSmtpTransport(config: SmtpConfig): SmtpTransport {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure && config.requireTls,
    auth: config.user && config.password ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

// SMTP replies that mean the server is refusing us, not the message (credentials, relaying or
// TLS policy): a problem for the operator that a retry may outlive, so transient, not `rejected`.
const OPERATOR_REPLY_CODES: ReadonlySet<number> = new Set([530, 534, 535, 538]);
// Node/nodemailer codes of the connection, authentication and protocol: transient.
// EENVELOPE is the one permanent nodemailer code: the server refused the recipient or sender.

/**
 * Permanent (`rejected`) or transient (`send_failed`). A 5xx reply to the message or the
 * recipient is permanent, except the operator problems above; a 4xx reply, a network error, a
 * timeout, a TLS or authentication problem is transient. Unknown errors are transient: a retry
 * is bounded by the queue's schedule (1, 5, 30 minutes), a wrongly permanent one loses the email.
 */
export function classifySmtpError(error: unknown): { error: EmailChannelError; detail?: string } {
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  const reply = typeof e.responseCode === "number" ? e.responseCode : undefined;
  const code = typeof e.code === "string" ? e.code : undefined;
  const detail = reply !== undefined ? String(reply) : code;
  if (reply !== undefined) {
    if (reply >= 500 && reply <= 599 && !OPERATOR_REPLY_CODES.has(reply)) return { error: "rejected", detail };
    return { error: "send_failed", detail };
  }
  if (code === "EENVELOPE") return { error: "rejected", detail };
  return { error: "send_failed", detail };
}

export function createSmtpEmailChannel(
  config: SmtpConfig,
  options: { transport?: SmtpTransport; log?: EmailLogger } = {},
): EmailChannel {
  const transport = options.transport ?? createSmtpTransport(config);
  const log = options.log ?? defaultLogger;
  return {
    name: "smtp",
    async send(message) {
      const refused = refuseUnsafeAddress(message.to);
      if (refused) return { ok: false, error: refused };
      if (!isSafeSubject(message.subject)) return { ok: false, error: "rejected" };
      try {
        const info = await transport.sendMail({ from: config.from, to: message.to, subject: message.subject, text: message.text });
        return { ok: true, providerMessageId: info.messageId || `smtp-${randomUUID()}`, costVnd: 0 };
      } catch (error) {
        const { error: code, detail } = classifySmtpError(error);
        log({ event: "email.send_failed", driver: "smtp", error: code, ...(detail ? { detail } : {}) });
        return { ok: false, error: code };
      }
    },
  };
}

/** Structured line, codes only: never an address, subject, body or provider text. */
function defaultLogger(event: Parameters<EmailLogger>[0]): void {
  console.warn(JSON.stringify(event));
}
